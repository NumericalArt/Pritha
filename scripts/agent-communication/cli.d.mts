export function runCommunicationCommand(argv:string[], options:{root:string;stateRoot:string;agentParent:string;print:(value:unknown)=>void}):Promise<{exitCode:number;result:Record<string,unknown>}>;
