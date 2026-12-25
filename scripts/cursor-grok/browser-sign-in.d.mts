export type CursorSignInView =
  | {state:'idle'|'starting'|'busy'|'failed'|'uninstalled'|'expired'|'cancelled'}
  | {state:'waiting';url:string;expiresAt:number}
  | {state:'connected';tier:string|null};
export class CursorBrowserSignIn {
  constructor(instance:{root:string;stateRoot:string});
  status(owner:string):Promise<CursorSignInView>;
  start(owner:string):CursorSignInView;
  cancel(owner:string):CursorSignInView;
}
