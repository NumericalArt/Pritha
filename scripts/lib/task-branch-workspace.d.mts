import type {ExecutionCoordinator} from './execution-coordinator.mjs';
import type {TaskWorkspace} from './task-workspace.mjs';

export type BranchMode='shared'|'clean'|'selected';
export type BranchFiles={mode:BranchMode;head:string;files:{name:string;status:string;hash:string|null;executable:boolean}[];excluded:number};
export function inspectBranchFiles(workspace:TaskWorkspace,mode:BranchMode,files?:string[]):Promise<BranchFiles>;
export function verifyBranchCopy(workspace:TaskWorkspace,review:BranchFiles,selected:string[]):Promise<void>;
export function prepareBranchWorkspace(coordinator:ExecutionCoordinator,directory:string,parent:TaskWorkspace,id:string,review:BranchFiles,selected:string[]):Promise<TaskWorkspace>;
