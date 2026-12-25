import {randomBytes} from 'node:crypto';
import {NextRequest,NextResponse} from 'next/server';
import {resolvePrithaRoot,resolvePrithaStateRoot} from '@/lib/pritha-paths';
import {CursorBrowserSignIn} from '../../../../../../../scripts/cursor-grok/browser-sign-in.mjs';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const cookie='pritha_cursor_enrollment';
const path='/api/settings/cursor-sign-in';
const headers={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','Vary':'Cookie'};
const globalServices=globalThis as typeof globalThis & {prithaCursorEnrollments?:Map<string,CursorBrowserSignIn>};
function service(){
  const root=resolvePrithaRoot(),stateRoot=resolvePrithaStateRoot(root),key=JSON.stringify([root,stateRoot]);
  const services=globalServices.prithaCursorEnrollments??=new Map();
  let value=services.get(key);
  if(!value){value=new CursorBrowserSignIn({root,stateRoot});services.set(key,value);}
  return value;
}
function browser(request:NextRequest){
  const token=request.cookies.get(cookie)?.value;
  return token && /^[a-f0-9]{64}$/.test(token)?token:null;
}
function owner(request:NextRequest,token:string){
  return JSON.stringify([request.headers.get('tailscale-user-login')??'',token]);
}
export async function GET(request:NextRequest){
  return NextResponse.json(await service().status(owner(request,browser(request)??'')),{headers});
}
export async function POST(request:NextRequest){
  const token=browser(request),action=request.headers.get('x-pritha-cursor-action');
  if(action==='prepare'){
    const response=NextResponse.json({ok:true},{headers});
    if(!token){
      const loopback=/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(request.headers.get('host')??'');
      response.cookies.set(cookie,randomBytes(32).toString('hex'),{httpOnly:true,sameSite:'strict',secure:!loopback || request.nextUrl.protocol==='https:',path});
    }
    return response;
  }
  if(!token || (action!=='start' && action!=='cancel'))return NextResponse.json({state:'failed'},{status:400,headers});
  const manager=service(),key=owner(request,token);
  return NextResponse.json(action==='start'?manager.start(key):manager.cancel(key),{headers});
}
