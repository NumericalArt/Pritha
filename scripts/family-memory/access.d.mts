export type FamilyContext = {root:string;stateRoot?:string;agentParent?:string};
export function approvedFamilyContract(options:FamilyContext, agentId:string): {selection:{dictionary:string;mode:string;role:string}} | null;
export function issueFamilyConnection(options:FamilyContext, agentId:string, projectPath:string, port:number):Record<string,string>;
export function hasFamilyGrant(options:FamilyContext, agentId:string):boolean;
export function reviewFamilyGrant(options:FamilyContext, agentId:string, approvedHash?:string):{agentId:string;contractHash:string;role:string;dictionary:string;mode:string;granted?:boolean};
export function revokeFamilyConnection(options:FamilyContext, agentId:string, removeGrant?:boolean, expectedToken?:string):void;
