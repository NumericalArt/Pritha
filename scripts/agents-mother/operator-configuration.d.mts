type Scope={root:string;stateRoot:string;agentParent:string};
type Change={provider:string;model:string}|{port:number};
export function configurationView(options:Scope,id:string):{agentId:string;contract:string;provider:string;model:string;phase:string;canChangeModel:boolean;available:boolean;pending:Change|null;policy:Record<string,unknown>};
export function reviseAgentConfiguration(options:Scope,id:string,change:Change,expectedContract:string,flags?:{resume?:boolean;withdraw?:boolean}):Promise<{phase:string;applied:boolean;withdrawn?:boolean;reason?:string|null}>;
export function changeModelPolicy(options:Scope,id:string,changes:Record<string,unknown>):Promise<Record<string,unknown>>;
