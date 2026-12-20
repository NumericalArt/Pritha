import path from 'node:path';
import {ProviderHostTools} from '../../../../../scripts/lib/provider-host-tools.mjs';
import {PROVIDER_FACTORY_TOOL,factoryBriefErrorDetail} from '../../../../../scripts/lib/provider-factory-tools.mjs';
import {ProviderApprovalBroker} from '../../../../../scripts/lib/provider-approvals.mjs';
import type {ExecutionCoordinator} from '../../../../../scripts/lib/execution-coordinator.mjs';
import {processTreeExited} from '../../../../../scripts/neuraldeep/process-snapshot.mjs';
import {FactoryBudget,FactoryBudgetError,type FactoryBudgetView} from '../../../../../scripts/agents-mother/factory-budget.mjs';

/** A terminal native turn is not proof that its host workers also exited. */
export function nativeFactoryProcessesExited(coordinator:ExecutionCoordinator,chatId:string,turnId:string){
  const rows=coordinator.listIntents({kind:'provider-tool',chatId,turnId,limit:1000});
  if(rows.length===1000)return false; // Never infer complete coverage from a truncated list.
  return rows.every(row=>{
    if(row.processProof){try{return processTreeExited(row.processProof);}catch{return false;}}
    return row.state==='approval_pending' || row.state==='reserved' || row.exitConfirmed===true;
  });
}

export function nativeFactoryTools() {
  const {name,description,inputSchema}=PROVIDER_FACTORY_TOOL;
  return [{type:'function',name,description,inputSchema}];
}
export const nativeFactoryInstructions = [
  'This is a host-bound Pritha agent-creation workflow. Use factory_step for all factory actions; your ordinary workspace is read-only.',
  'Read workflowBudget and recommendedBuildBudget in status. Size the build to the work and the available shared allowance. Cached history counts on every model request.',
  'A factory_step can run the builder and Trials for minutes. Await that call. In code mode use yield_time_ms: 120000 for long calls and for waits on the same cell. Never run a sleep loop or poll factory status while the call is pending. End the turn when the host needs an operator decision. The task panel can show progress without a model request.',
  'First call status and resume its saved phase. Use the saved creation policy: a new standard local proposal delegates document decisions to Pritha under the creation request, without two extra user votes. Existing/custom workflows preserve their approvals. Continue through research, scaffold, bounded delivery, Trials and finish.',
  'For a new local API agent, prefer factory_step action propose with the complete brief, proposed build limits and product examples. Refer to brief.coreFunctions by one-based numbers in each example.functions. The host owns commands, ports, document hashes, verifier generation and attributed document decisions. For a saved structured proposal use action continue. Use low-level draft tools only when the task actually needs a custom revision.',
  'For custom or existing drafts, read scaffold_plan before Contract approval and use prepare_product_trial with the draft Outcome hash and exact HTTP/CLI JSON cases before Outcome approval. The propose controller owns these steps for new local API agents. Structural smoke alone cannot approve a product.',
  'When a brief specifies a deterministic local HTTP/CLI product, set childModelProvider and childModelId to none, use built-in Node and repositoryAdoptionMode none, and propose limits. Ask only for choices that affect behavior, expense or access. The host can supply operation_id. After a tool response with continued steps use the saved phase, not the next step from the original action. For model-led local creation read the saved memory research, then research_decide with your implementation rationale. Consult primary documentation for concrete uncertainties; external topic coverage is advisory. Unavailable optional sources do not prevent implementation. Never label unread sources verified. Report the verified directory, first-use command and observed output; never report a completed controller turn as a completed product.',
  'Do not request approval again for accepted documents. Do not edit private factory state or use shell commands to bypass the host tools. Stop for a changed budget or user-judged acceptance; never publish, deploy, merge or enable services.',
].join('\n');

type Lease = {owner:string;generation:string;assertOwned:()=>void};
type Options = {root:string;stateRoot:string;privateRoot:string;cwd:string;chatId:string;turnId:string;threadId:string;agentParent?:string;
  nativeTurnId:()=>string;lease:Lease;coordinator:ExecutionCoordinator;slug:string;target:string;model:string;effort?:string;
  initialMaxTokens?:number;emit:()=>void;onBudgetStop?:()=>Promise<void>};

/** Native transcript stays in Codex. Only factory tool receipts and document
 * decisions use the same host machinery as the external-provider workflows. */
export class NativeFactoryTurn {
  private controller=new AbortController();
  private approvals:ProviderApprovalBroker;
  private host:ProviderHostTools;
  private budget:FactoryBudget;
  private clock:number|null=null;
  private hostCalls=0;
  private stopped:string|null=null;
  constructor(private options:Options){
    const o=options;
    this.budget=new FactoryBudget({...o,connectorId:'codex'});
    this.approvals=new ProviderApprovalBroker({coordinator:o.coordinator,chatId:o.chatId,turnId:o.turnId,lease:o.lease,signal:this.controller.signal,emit:o.emit});
    this.host=new ProviderHostTools({root:o.root,stateRoot:o.stateRoot,privateRoot:path.join(o.privateRoot,'factory-tools'),cwd:o.cwd,
      connectorId:'codex',chatId:o.chatId,turnId:o.turnId,lease:o.lease,coordinator:o.coordinator,sandbox:'read-only',signal:this.controller.signal,
      factory:{creationMode:'model-led',slug:o.slug,target:o.target,model:o.model,effort:o.effort,agentParent:o.agentParent},approve:(request:Parameters<ProviderApprovalBroker['ask']>[0])=>this.approvals.ask(request)});
  }
  private stopReason(value:FactoryBudgetView,estimatedTokens:number){
    if(!value.remainingTokens)return 'factory_token_budget_exhausted';
    if(!value.remainingActiveMs)return 'factory_time_budget_exhausted';
    if(value.remainingTokens<estimatedTokens)return 'factory_budget_input_headroom';
    return null;
  }
  async admit(previousCounter?:number,inputBytes=0){
    const saved=await this.budget.ensure({coordinator:this.options.coordinator});
    const value=previousCounter===undefined?saved:await this.budget.native('native-parent','preparation',previousCounter);
    // The native runtime owns the full prompt. Use the visible cold-start context
    // until it reports the size of one real request, including cached input.
    const coldStartBytes=Buffer.byteLength(nativeFactoryInstructions)+Buffer.byteLength(JSON.stringify(nativeFactoryTools()));
    const estimate=(value.lastPreparationRequestTokens ?? coldStartBytes)+inputBytes;
    const reason=this.stopReason(value,estimate);
    if(reason)throw new FactoryBudgetError(reason);
    this.clock=Date.now();
  }
  async observeUsage(counter?:number,lastRequestTokens?:number){
    const now=Date.now(),delta=this.hostCalls || this.clock===null?0:Math.max(0,now-this.clock);this.clock=now;
    let value:FactoryBudgetView;
    try{value=await this.budget.native('native-parent','preparation',counter,delta,lastRequestTokens);}
    catch(error){
      this.stopped ??='factory_budget_receipt_conflict';
      if(this.options.nativeTurnId())await this.options.onBudgetStop?.();
      throw error;
    }
    this.stopped ??=this.stopReason(value,value.lastPreparationRequestTokens ?? 0);
    if(this.stopped && this.options.nativeTurnId())await this.options.onBudgetStop?.();
    return Boolean(this.stopped);
  }
  async call(params:Record<string,unknown>){
    if(params.threadId!==this.options.threadId || !params.turnId || params.turnId!==this.options.nativeTurnId()
      || params.tool!=='factory_step' || params.namespace!=null || typeof params.callId!=='string')throw new Error('factory_binding_changed');
    this.options.lease.assertOwned();
    let input=params.arguments;
    if(typeof input==='string'){if(Buffer.byteLength(input)>60000)throw new Error('factory_input_invalid');input=JSON.parse(input);}
    if(!input || typeof input!=='object' || Array.isArray(input) || Buffer.byteLength(JSON.stringify(input))>60000)throw new Error('factory_input_invalid');
    if(await this.observeUsage())return {success:false,contentItems:[{type:'inputText',text:JSON.stringify({error:this.stopped})}]};
    this.hostCalls++;
    try{
      const result=await this.host.call('factory_step',input);
      const failed=result.content.some(item=>{try{return JSON.parse(item.text).status==='failed';}catch{return false;}});
      return {success:result.isError!==true && !failed,contentItems:result.content.filter(item=>item.type==='text').map(item=>({type:'inputText',text:item.text}))};
    }catch(error){
      const code=(error as {code?:string}).code;
      return {success:false,contentItems:[{type:'inputText',text:JSON.stringify(factoryBriefErrorDetail(error) || {error:code && /^(factory|provider|operator)_[a-z_]{1,90}$/.test(code)?code:'factory_tool_failed'})}]};
    }finally{this.hostCalls--;this.clock=Date.now();await this.observeUsage();}
  }
  async close(){
    this.controller.abort();this.approvals.close();
    const now=Date.now();
    if(this.clock!==null)await this.budget.native('native-parent','preparation',undefined,this.hostCalls?0:Math.max(0,now-this.clock));
    this.clock=null;
    return this.host.close();
  }
}
