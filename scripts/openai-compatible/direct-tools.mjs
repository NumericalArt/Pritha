import {createHash} from 'node:crypto';
import path from 'node:path';
import {ProviderHostTools} from '../lib/provider-host-tools.mjs';

const str={type:'string'},offset={type:'integer',minimum:0};
const definitions=[
  ['list_files','List a workspace directory.',{path:str}],
  ['read_file','Read a workspace text file. Continue at nextOffset.',{path:str,offset}],
  ['write_file','Create or replace a file. Read an existing file first.',{path:str,content:str}],
  ['edit_file','Replace unique text in a file you have read.',{path:str,old_text:str,new_text:str}],
  ['run_command','Run a command in the workspace after approval. Supply argv as separate strings.',{argv:{type:'array',items:str}}],
  ['read_result','Read more command output by operation ID and offset.',{operation_id:str,offset}],
];
export function directToolSchemas(sandbox){
  return definitions.filter(([name])=>sandbox==='workspace-write' || !['write_file','edit_file'].includes(name))
    .map(([name,description,properties])=>({type:'function',function:{name,description,parameters:{
      type:'object',properties,required:Object.keys(properties).filter(key=>key!=='offset'),additionalProperties:false}}}));
}
const fail=code=>Object.assign(new Error('The model requested an unavailable workspace operation.'),{code});
const WINDOW=2048;
function compact(result,name){
  const payload=JSON.parse(result.content[0].text);
  if(name==='list_files')return {files:payload.files.slice(0,64).map(row=>row.name+(row.directory?'/':'')),truncated:payload.truncated || payload.files.length>64};
  if(typeof payload.text==='string' && payload.text.length>WINDOW){
    payload.text=payload.text.slice(0,WINDOW);payload.nextOffset=(payload.offset || 0)+WINDOW;
  }
  return payload;
}

/** Operation IDs and compare-and-swap hashes belong to the host. The model
 * sees short argument schemas and cannot pick a different workspace or policy. */
export class DirectWorkspaceTools{
  constructor(options){
    this.options=options;
    this.host=new ProviderHostTools({...options.hostExecutionContext,root:options.root,cwd:options.cwd,stateRoot:options.stateRoot,privateRoot:options.privateRoot,
      connectorId:options.connectorId,sandbox:options.sandbox,approve:options.approve,signal:options.signal,onProcessEvidence:options.onProcessEvidence});
    this.schemas=directToolSchemas(options.sandbox);
    this.versions=new Map();
  }
  parse(call){
    const tool=this.schemas.find(row=>row.function.name===call.function.name)?.function;
    if(!tool)throw fail('provider_tool_identity_mismatch');
    let args;try{args=JSON.parse(call.function.arguments);}catch{throw fail('provider_tool_input_invalid');}
    if(!args || typeof args!=='object' || Array.isArray(args) ||
      Object.keys(args).some(key=>!Object.hasOwn(tool.parameters.properties,key)) ||
      tool.parameters.required.some(key=>!Object.hasOwn(args,key)))throw fail('provider_tool_input_invalid');
    return {name:tool.name,args};
  }
  async call(call,{name,args}){
    const input={...args},file=typeof args.path==='string'?path.resolve(this.options.cwd,args.path):null;
    if(name==='read_file' || name==='read_result')input.length=WINDOW;
    if(['write_file','edit_file','run_command'].includes(name)){
      input.operation_id='direct_'+createHash('sha256').update(this.options.hostExecutionContext.turnId+'\0'+call.id).digest('hex').slice(0,32);
      if(name!=='run_command')input.expected_sha256=this.versions.get(file) ?? null;
    }
    const result=await this.host.call(name,input);
    const value=compact(result,name);
    if(name==='read_file')this.versions.set(file,value.sha256);
    if(!result.isError && ['write_file','edit_file'].includes(name)){
      const receipt=JSON.parse(value.text);
      this.versions.set(file,receipt.sha256);
    }
    return {content:JSON.stringify(value),isError:result.isError===true,declined:value.status==='declined'};
  }
  close(){return this.host.close();}
}
