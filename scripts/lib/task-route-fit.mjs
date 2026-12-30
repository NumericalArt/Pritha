// Only these capability names, counts and limits enter a switch review. Tool
// arguments, search terms, attachment handles and drafts stay out of the report.
import {ChatHistoryError} from '../neuraldeep/chat-history-store.mjs';
import {dialogueNeeds} from './task-dialogue-needs.mjs';

const labels={
  read:'Read workspace files',edit:'Edit workspace files',command:'Run commands and tests',ask:'Ask for input through a tool',
  web:'Search the web',external:'Use a specialized or external tool',image:'Inspect image attachments',file:'Read attached files',
  chain:'Carry out a multi-step task',json:'Return structured JSON'
};
const categories=Object.keys(labels);
const hostTools={read_file:'read',list_files:'read',read_result:'read',write_file:'edit',edit_file:'edit',apply_patch:'edit',
  run_command:'command',exec_command:'command',ask_user:'ask',request_user_input:'ask',web_search:'web',web_search_query:'web',update_plan:'chain'};
const integer=(n,max)=>Number.isSafeInteger(n) && n>=0 && n<=max;

export function taskNeeds(value={}) {
  const invalid=()=>{throw new ChatHistoryError('invalid_request','Use the supported task requirements and nonnegative whole-number limits.',400);};
  if(!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).some(k=>!['required','draftHints','minOutput','minCalls','draftBytes','attachmentBytes','images','files'].includes(k)))invalid();
  const {required=[],draftHints=[],minOutput=0,minCalls=0,draftBytes=0,attachmentBytes=0,images=0,files=0}=value;
  if(!Array.isArray(required) || required.length>categories.length || required.some(id=>!categories.includes(id)) ||
     !Array.isArray(draftHints) || draftHints.length>2 || draftHints.some(id=>id!=='json' && id!=='chain') ||
     !integer(minOutput,10000000) || !integer(minCalls,10000) || !integer(draftBytes,1000000000) || !integer(attachmentBytes,10000000000) ||
     !integer(images,1000) || !integer(files,1000))invalid();
  return {required:[...new Set(required)].sort(),draftHints:[...new Set(draftHints)].sort(),minOutput,minCalls,draftBytes,attachmentBytes,images,files};
}

export function turnWorkload(turn) {
  const used=new Set(), completed=new Set();
  let calls=0,completedCalls=0,validJson=false;
  function message(row) {
    if(row.role==='user'){
      for(const id of dialogueNeeds(row.markdown))used.add(id);
      for(const file of row.attachments || [])used.add(file.kind==='image'?'image':'file');
    }else if(row.phase!=='commentary' && row.status==='completed' && /^\s*[\[{]/.test(row.markdown) && row.markdown.length<=32768){
      try{const parsed=JSON.parse(row.markdown);validJson ||= Boolean(parsed && typeof parsed==='object');}catch{}
    }
  }
  message(turn.userMessage);
  return {
    item(row){
      if(row.kind==='user_message' || row.kind==='assistant_message'){message(row.message);return;}
      let id;
      if(row.kind==='tool'){
        const raw=String(row.toolName),prefix=/^mcp__pritha__|^pritha[.:/]/;
        const workspace=row.toolOrigin==='workspace' || row.toolOrigin!=='external' && prefix.test(raw);
        const name=raw.replace(prefix,'');
        id=workspace && Object.hasOwn(hostTools,name)?hostTools[name]:'external';
      }else id=({command:'command',file_change:'edit',web_search:'web',plan:'chain'})[row.kind];
      if(!id)return;
      used.add(id);
      if(row.kind!=='plan')calls++;
      if(row.status==='completed' && (row.kind!=='command' || row.exitCode===0)){
        completed.add(id);
        if(row.kind!=='plan')completedCalls++;
      }
    },
    finish(){
      if(calls>1)used.add('chain');
      if(completedCalls>1)completed.add('chain');
      return {used:[...used].sort(),completed:[...completed].sort(),calls,completedCalls,validJson};
    }
  };
}

export function taskWorkload(db,chat,recipient,point) {
  const used=new Set(),proven=new Set();
  let maxCalls=0,recipientCalls=0,unmeasured=0,recipientJson=false;
  const end=point?.turnSequence ?? Number.MAX_SAFE_INTEGER;
  const rows=db.statement(`SELECT s.local,s.session,s.status,w.features FROM conversation_sources s JOIN turns t ON t.chat=s.chat AND t.id=s.local
    LEFT JOIN handoff_task_work w ON w.chat=s.chat AND w.turn=s.local WHERE s.chat=? AND t.sequence<=?`);
  for(const row of rows.iterate(chat,end)){
    const work=point?.turnId===row.local?point.work:JSON.parse(row.features);
    if(!work){unmeasured++;continue;}
    for(const id of work.used)used.add(id);
    maxCalls=Math.max(maxCalls,work.calls);
    if(row.session===recipient && row.status==='completed'){
      for(const id of work.completed)proven.add(id);
      recipientCalls=Math.max(recipientCalls,work.completedCalls);
      recipientJson ||= work.validJson;
    }
  }
  const output=point?db.statement(`SELECT max(json_extract(e.ref,'$.outputTokens')) AS tokens FROM conversation_events e
    JOIN conversation_sources s ON s.chat=e.chat AND s.revision=e.revision AND s.source=e.source JOIN turns t ON t.chat=s.chat AND t.id=s.local
    WHERE e.chat=? AND e.kind='usage' AND t.sequence<?`).get(chat,end).tokens
    :db.statement("SELECT max(json_extract(ref,'$.outputTokens')) AS tokens FROM conversation_events WHERE chat=? AND kind='usage'").get(chat).tokens;
  const result=db.statement(`SELECT max(x.bytes) AS bytes FROM items i JOIN texts x ON x.hash=i.body JOIN turns t ON t.chat=i.chat AND t.id=i.turn_id
    WHERE i.chat=? AND i.kind IN ('tool','command') AND (t.sequence<? OR (t.sequence=? AND i.sequence<=? AND i.id NOT GLOB 'verified_*'))`).get(chat,end,end,point?.itemSequence ?? 0).bytes;
  const invalidTools=db.statement("SELECT count(*) AS n FROM conversation_sources s JOIN turns t ON t.chat=s.chat AND t.id=s.local WHERE s.chat=? AND s.session=? AND t.sequence<? AND json_extract(t.meta,'$.error.code') IN ('provider_tool_input_invalid','provider_tool_duplicate_call','provider_tool_identity_mismatch')").get(chat,recipient,end).n;
  return {used:[...used].sort(),proven:[...proven].sort(),maxCalls,recipientCalls,recipientJson,invalidTools,unmeasured,peakOutput:output || 0,peakResult:result || 0};
}

export function textOnlyTaskProfile(maxOutput, reasoningOff = false) {
  return {capabilities:{read:false,edit:false,command:false,ask:false,web:false,external:false,image:false,file:false},maxCalls:0,maxOutput,reasoningOff};
}

export function assessTaskRoute(work,profile,needs,context) {
  const issues=[],warn=text=>issues.push({severity:'review',text}),block=text=>issues.push({severity:'blocked',text});
  const target=profile.task,required=new Set(needs.required);
  if(needs.images)required.add('image');
  if(needs.files)required.add('file');
  if(needs.minCalls>1)required.add('chain');
  const checks=categories.map(id=>{
    const observed=work.used.includes(id),hint=needs.draftHints.includes(id),needed=required.has(id);
    let supported=target.capabilities[id] ?? null;
    if(id==='chain')supported=target.maxCalls!=null && target.maxCalls<2 ? false : work.recipientCalls>=Math.max(2,needs.minCalls,work.maxCalls) || null;
    if(id==='json')supported=null;
    const state=supported===true?'supported':supported===false?'unavailable':'unverified';
    const inDraft=id==='image' && needs.images>0 || id==='file' && needs.files>0;
    if(needed && (supported===false || inDraft && supported!==true)){
      block(labels[id]+(inDraft?' is required by an attachment in the draft. Remove it or choose a route with verified support.':' is required for the next step. Choose a route that provides it or revise the requirement.'));
    }else if((needed || observed || hint) && supported!==true){
      if(id==='chain')warn('This model and transport have no comparable completed tool sequence recorded in this thread. Split the work into shorter turns or choose a proven route.');
      else if(id==='json')warn((work.recipientJson?'This destination previously returned valid JSON. The required schema still needs verification.':'This destination has no verified structured answer for the task.')+' Keep the format requirement and its verification in the handoff.');
      else warn(labels[id]+' '+(supported===false?'was used earlier and is unavailable here.':'has unverified support on this route.')+' Check whether the next step depends on it.');
    }
    return {id,label:labels[id],observed,inDraft:hint || inDraft,required:needed,state,usedByRecipient:id==='json'?work.recipientJson:work.proven.includes(id)};
  });
  if(target.maxCalls!=null && needs.minCalls>target.maxCalls)block('The next step needs '+needs.minCalls+' tool calls in one turn. This harness allows '+target.maxCalls+'. Choose another transport or split the step.');
  else if(target.maxCalls!=null && work.maxCalls>target.maxCalls)warn('Earlier work used '+work.maxCalls+' tool calls in a turn. This harness allows '+target.maxCalls+'. Split the next step or change transport.');
  else if(target.maxCalls==null && needs.minCalls>work.recipientCalls)warn('The per-turn tool limit is unverified for the requested '+needs.minCalls+' calls.');
  if(needs.minOutput && target.maxOutput==null)warn('The destination has no verified output limit for the requested '+needs.minOutput+' tokens.');
  if(target.maxOutput!=null && needs.minOutput>target.maxOutput)block('The required answer exceeds the destination output limit. Reduce the requested output or choose another model.');
  else if(target.maxOutput!=null && work.peakOutput>target.maxOutput)warn('A previous turn used '+work.peakOutput+' output tokens. This route permits '+target.maxOutput+' per response.');
  if(target.reasoningOff && (required.has('chain') || work.used.includes('chain')))warn('Reasoning is disabled for this model selection. Review its ability to complete the remaining steps.');
  if(work.unmeasured)warn('Tool history is incomplete for '+work.unmeasured+' earlier turns. Mark any tools still needed for the next step.');
  if(work.invalidTools)warn('This destination previously returned invalid tool calls in '+work.invalidTools+' turns of this thread. Verify the next tool result or choose another model.');
  if(context.available<=0)block('The draft, attachments and response reservation leave no room for a next turn. Shorten the draft or choose a larger route.');
  else if(context.problem)block(context.problem);
  if(!context.direct && !context.problem && !context.planned)block('Shorten the selected context or configure a Context Handoff model.');
  const headroom=context.packetBytes==null?null:Math.max(0,context.available-context.packetBytes);
  if(headroom!=null && headroom<work.peakResult)warn('After the handoff, the conservative input budget leaves '+headroom+' bytes. A prior tool result was '+work.peakResult+' bytes. Reduce the selected history or split later tool work.');
  if(context.total && context.selected===0 && !context.resumes)warn('The new session will receive none of the earlier dialogue. Include the task instructions or put them in the draft.');
  for(const id of context.missingInstructions){
    const report=required.has(id) && !context.resumes && !needs.draftHints.includes(id)?block:warn;
    report((id==='json'?'The earlier output-format instruction':'The earlier numbered plan')+' is outside the selected dialogue. Include it or restate it in the draft if it still applies.');
  }
  if(context.missingFormat){
    const report=required.has('json')?block:warn;
    report('The prepared summary does not carry the full format instruction from '+context.missingFormat+' selected message(s). Reduce the selection to send the instruction verbatim or choose a larger route.');
  }
  return {status:issues.some(i=>i.severity==='blocked')?'blocked':issues.length?'review':'ready',issues,checks,
    availableBytes:Math.max(0,context.available),remainingBytes:headroom,window:profile.contextTokens || null,maxOutput:target.maxOutput,
    maxCalls:target.maxCalls,observedCalls:work.maxCalls,recipientCalls:work.recipientCalls,observedOutput:work.peakOutput};
}

// Keep the admitted requirements for the first real turn. Gains and unrelated
// changes are harmless. A weaker capability used by this task needs a new review.
export function guardForReview(fit,profile,needs) {
  const relevant=fit.checks.filter(row=>row.observed || row.required || row.inDraft).map(row=>row.id);
  return {relevant,capabilities:profile.task,output:Math.max(needs?.minOutput || 0,fit.observedOutput),
    calls:Math.max(needs?.minCalls || 0,fit.observedCalls),reservedOutput:needs?.minOutput || 0};
}

export function verifyTaskRoute(guard,current) {
  const old=guard.capabilities;
  const shrank=(before,after,needed)=>needed>0 && (
    before!=null && after==null && needed<=before ||
    after!=null && after<needed && (before==null || after<before));
  const lost=guard.relevant.some(id=>old.capabilities[id]===true && current.capabilities[id]!==true ||
    old.capabilities[id]==null && current.capabilities[id]===false);
  if(lost || shrank(old.maxOutput,current.maxOutput,guard.output) || shrank(old.maxCalls,current.maxCalls,guard.calls) ||
      guard.relevant.includes('chain') && !old.reasoningOff && current.reasoningOff)
    throw new ChatHistoryError('task_route_capabilities_changed','The destination capabilities changed after confirmation. Review the executor again before sending this draft.',409);
}
