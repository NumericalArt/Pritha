import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { privateStateFile } from "../lib/private-state-path.mjs";
import { ExecutionBackendError } from "./execution-backends.mjs";

export function validGoal(goal, receipt) {
  return goal?.threadId === receipt.thread_id && goal?.objective === receipt.goal_objective
    && goal?.tokenBudget === receipt.token_budget && Number.isSafeInteger(goal?.tokensUsed) && goal.tokensUsed >= 0;
}

function mismatch() {
  return new ExecutionBackendError("executor_recovery_mismatch", "The native history does not prove an empty interrupted Goal continuation for the bound build");
}

function requireEvidence(condition) {
  if (!condition) throw mismatch();
}

const isCount = n => Number.isSafeInteger(n) && n >= 0;
const tokenFields = ["input_tokens", "cached_input_tokens", "output_tokens", "total_tokens"];

function verifyResponse(record, threadId, turnId, responses, totals) {
  requireEvidence(record.thread_id === threadId && record.turn_id === turnId
    && typeof record.response_id === "string" && record.response_id && !responses.has(record.response_id));
  responses.add(record.response_id);
  const usage = record.usage;
  for (const key of tokenFields) {
    requireEvidence(isCount(usage?.[key]));
    totals[key] += usage[key];
    requireEvidence(isCount(totals[key]) && totals[key] === record.thread_token_usage?.[key]);
  }
  requireEvidence(usage.cached_input_tokens <= usage.input_tokens && usage.total_tokens === usage.input_tokens + usage.output_tokens);
}

function hasDeliveryInput(turn, receipt) {
  const inputs = turn.items.filter(item => item.type === "userMessage");
  if (inputs.length !== 1) return false;
  const content = inputs[0].content;
  if (!Array.isArray(content) || content.length !== 1 || content[0]?.type !== "text") return false;
  const text = content[0].text;
  const marker = "\nDelivery payload:\n";
  if (typeof text !== "string" || !text.includes(marker)) return false;
  const payload = JSON.parse(text.slice(text.indexOf(marker) + marker.length));
  return payload.run_id === receipt.run_id && payload.iteration === receipt.iteration;
}

async function readEvidence(lines, thread, receipt) {
  const [primary, tail] = thread.turns;
  const model = receipt.model_observed || receipt.model_requested;
  const responses = new Set();
  const totals = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, total_tokens: 0 };
  let phase = "header", goal, lastCounter, tailRootId;
  for await (const line of lines) {
    const { type, payload: p } = JSON.parse(line);
    if (phase === "header") {
      requireEvidence(type === "session_meta" && p.id === thread.id && p.cwd === thread.cwd
        && (!receipt.provider_observed || p.model_provider === receipt.provider_observed));
      phase = "before-primary";
      continue;
    }
    requireEvidence(type !== "session_meta");
    const event = type === "event_msg" ? p.type : null;
    if (event === "task_started") {
      if (phase === "before-primary" && p.turn_id === primary.id) phase = "primary";
      else {
        // Older App Servers omit rootTurnId in thread/read. The persisted start
        // and its attribution must still agree about a root within this build.
        tailRootId = p.root_turn_id;
        requireEvidence(phase === "after-primary" && p.turn_id === tail.id && [primary.id, tail.id].includes(tailRootId)
          && (tail.rootTurnId === undefined || tail.rootTurnId === tailRootId)
          && p.turn_attribution?.turn_trigger === "goal" && p.turn_attribution.turn_id === tail.id
          && p.turn_attribution.root_turn_id === tailRootId
          && (p.turn_attribution.parent_turn_id == null || p.turn_attribution.parent_turn_id === primary.id));
        phase = "tail";
      }
    } else if (event === "task_complete") {
      requireEvidence(phase === "primary" && p.turn_id === primary.id);
      phase = "after-primary";
    } else if (event === "turn_aborted") {
      requireEvidence(phase === "tail" && p.turn_id === tail.id && p.reason === "interrupted"
        && (p.root_turn_id === undefined || p.root_turn_id === tailRootId));
      phase = "finished";
    } else if (type === "token_usage_record") {
      requireEvidence(phase === "primary");
      verifyResponse(p, thread.id, primary.id, responses, totals);
    } else if (phase === "before-primary") {
      requireEvidence(event === "thread_settings_applied" || (event === "thread_goal_updated" && p.threadId === thread.id
        && validGoal(p.goal, receipt) && p.goal.tokensUsed === 0 && ["paused", "active"].includes(p.goal.status)));
    } else if (type === "turn_context") {
      requireEvidence(p.cwd === thread.cwd && (!model || p.model === model)
        && (!receipt.effort_requested || p.effort === receipt.effort_requested)
        && ((phase === "primary" && p.turn_id === primary.id) || (phase === "tail" && p.turn_id === tail.id)));
    } else if (phase === "after-primary" || phase === "tail" || phase === "finished") {
      if (event === "thread_goal_updated") {
        requireEvidence(p.threadId === thread.id && validGoal(p.goal, receipt) && p.goal.status === "paused"
          && (!goal || p.goal.tokensUsed === goal.tokensUsed));
        goal = p.goal;
      } else {
        // Native housekeeping may insert developer text into the automatic turn.
        // Any user input, model output, tool work or unknown event makes it ambiguous.
        requireEvidence(phase === "tail" && type === "response_item" && p.type === "message" && p.role === "developer"
          && Array.isArray(p.content) && p.content.every(part => part.type === "input_text" && typeof part.text === "string"));
      }
    } else if (event === "token_count" && p.info?.total_token_usage) {
      lastCounter = p.info.total_token_usage;
    }
  }
  requireEvidence(phase === "finished" && responses.size > 0 && goal
    && tokenFields.every(key => lastCounter?.[key] === totals[key])
    && goal.tokensUsed === totals.total_tokens - totals.cached_input_tokens);

  // A prior measured thread counter includes cache hits. Keep its original units and ledger key.
  const useThreadCounter = receipt.budget_enforcement === "native-thread-total" || receipt.usage_status === "measured" && receipt.usage_source === "thread-token-usage";
  const tokens = useThreadCounter ? totals.total_tokens : goal.tokensUsed;
  requireEvidence(receipt.usage_status === "unknown" || (receipt.usage_status === "measured" && receipt.tokens_used === tokens
    && (useThreadCounter || receipt.usage_source === "goal")));
  return { tokens, source: useThreadCounter ? "thread-token-usage" : "goal" };
}

async function readRollout(thread,receipt,codexHome,inspect){
  requireEvidence(path.isAbsolute(codexHome) && path.isAbsolute(thread.path));
  const file=privateStateFile(codexHome,thread.path,{createDirectory:false});
  const [directory]=path.relative(await realpath(codexHome),file).split(path.sep);
  const archived=directory==='archived_sessions';
  requireEvidence((archived || directory==='sessions') && path.basename(file).endsWith('-'+thread.id+'.jsonl'));
  const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const before=await handle.stat({bigint:true});
    requireEvidence(before.isFile() && before.nlink===1n);
    const evidence=await inspect(handle.readLines({autoClose:false}),thread,receipt);
    const after=await lstat(file,{bigint:true});
    requireEvidence(after.dev===before.dev && after.ino===before.ino && after.size===before.size && after.mtimeNs===before.mtimeNs && after.ctimeNs===before.ctimeNs);
    return {...evidence,archived};
  }finally{await handle.close();}
}

// Reconnect can lose the live notification. Read the one identified build
// and check its per-response totals against the final cumulative counter.
export async function inspectFactoryBuildCounter(thread,receipt,codexHome){
  try{
    const [turn]=thread.turns;
    requireEvidence(thread.turns.length===1 && thread.id===receipt.thread_id && thread.ephemeral===false
      && turn?.id===receipt.turn_id && ['completed','interrupted','failed'].includes(turn.status)
      && hasDeliveryInput(turn,receipt) && (!receipt.provider_observed || receipt.provider_observed===thread.modelProvider));
    return await readRollout(thread,receipt,codexHome,async lines=>{
      const responses=new Set(),totals=Object.fromEntries(tokenFields.map(key=>[key,0]));
      let header=false,final;
      for await(const line of lines){
        const {type,payload}=JSON.parse(line);
        if(!header){requireEvidence(type==='session_meta' && payload.id===thread.id && payload.cwd===thread.cwd);header=true;continue;}
        requireEvidence(type!=='session_meta');
        if(type==='token_usage_record')verifyResponse(payload,thread.id,turn.id,responses,totals);
        if(type==='event_msg' && payload.type==='task_started')requireEvidence(payload.turn_id===turn.id);
        if(type==='event_msg' && payload.type==='token_count' && payload.info?.total_token_usage)final=payload.info.total_token_usage;
      }
      requireEvidence(responses.size>0 && tokenFields.every(key=>totals[key]===final?.[key]));
      requireEvidence(receipt.usage_status!=='measured' || receipt.usage_source==='thread-token-usage' && receipt.tokens_used===totals.total_tokens);
      return {tokens:totals.total_tokens};
    });
  }catch{throw mismatch();}
}

/** Verify the exact rollout named by the bound App Server. Never scan native history or copy its contents. */
export async function inspectGoalContinuation(thread, receipt, codexHome) {
  try {
    const [primary, tail] = thread.turns;
    requireEvidence(thread.turns.length === 2 && thread.ephemeral === false && thread.id === receipt.thread_id
      && ["idle", "notLoaded"].includes(thread.status?.type)
      && typeof receipt.run_id === "string" && receipt.run_id && Number.isSafeInteger(receipt.iteration) && receipt.iteration > 0
      && (!receipt.usage_scope || receipt.usage_scope === "build-executor")
      && receipt.goal_enforcement === "required" && typeof receipt.goal_objective === "string" && receipt.goal_objective
      && Number.isSafeInteger(receipt.token_budget) && receipt.token_budget > 0 && !receipt.error_code
      && ["dispatching", "running", "uncertain", "completed"].includes(receipt.status)
      && ["unknown", "completed"].includes(receipt.turn_status)
      && (!receipt.provider_observed || receipt.provider_observed === thread.modelProvider)
      && (!receipt.model_observed || !thread.model || receipt.model_observed === thread.model));
    requireEvidence(primary?.id && primary.status === "completed" && primary.error == null && primary.itemsView === "full" && Array.isArray(primary.items)
      && (!receipt.turn_id || primary.id === receipt.turn_id) && hasDeliveryInput(primary, receipt)
      && tail?.id && tail.id !== primary.id && tail.status === "interrupted" && tail.error == null && tail.itemsView === "full"
      && Array.isArray(tail.items) && tail.items.length === 0 && isCount(primary.completedAt)
      && isCount(tail.startedAt) && tail.startedAt >= primary.completedAt && isCount(tail.completedAt) && tail.completedAt >= tail.startedAt);
    return await readRollout(thread,receipt,codexHome,readEvidence);
  } catch {
    // Filesystem errors, incomplete records and unknown runtime formats all leave the receipt unresolved.
    throw mismatch();
  }
}
