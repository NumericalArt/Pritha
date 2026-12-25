import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {setImmediate as tick,setTimeout as wait} from 'node:timers/promises';
import test from 'node:test';
import {CursorBrowserSignIn} from '../scripts/cursor-grok/browser-sign-in.mjs';
import {cursorVerificationLink,readCursorVerificationLines} from '../scripts/cursor-grok/verification-link.mjs';

const callback=new URL('https://cursor.com/loginDeepControl');
callback.search=new URLSearchParams({challenge:'a'.repeat(43),uuid:'10000000-0000-4000-8000-000000000001',mode:'login',
  redirectTarget:'cli',surface:'grok-build',supportsSelectedTeamLogin:'true',signInStarted:'1'}).toString();
const verification=new URL('https://cursor.com/api/auth/login');
verification.search=new URLSearchParams({redirect_uri:callback.pathname+callback.search,force_authkit:'1'}).toString();

test('only the pinned operator link and its Cursor callback reach the browser',()=>{
  assert.equal(cursorVerificationLink(verification.href),verification.href);
  for(const candidate of [new URL('/elsewhere',verification),new URL(verification.href.replace('https://','http://')),
    new URL(verification.href.replace('cursor.com','example.invalid'))])assert.equal(cursorVerificationLink(candidate.href),null);
  for(const wrong of ['https://example.invalid/login','https://cursor.com/other',callback.href+'&other=1']){
    const outer=new URL(verification);outer.searchParams.set('redirect_uri',wrong);assert.equal(cursorVerificationLink(outer.href),null);
  }
  const stream=new PassThrough(),received=[];let invalid=0;
  readCursorVerificationLines(stream,url=>received.push(url),()=>invalid++);
  stream.write('Open this URL in a browser to sign in:\n  '+verification.href.slice(0,40));
  assert.equal(received.length,0);
  stream.write(verification.href.slice(40)+'\r\n\nWaiting for sign-in…\n');
  stream.write('https://example.invalid/unsupported\n');stream.end();
  assert.deepEqual(received,[verification.href]);assert.equal(invalid,1);
});

function controlled(timeout=10000){
  let release,linked=false,logins=0;
  const manager=new CursorBrowserSignIn({},async(_instance,action,signal,onLink)=>{
    if(action==='status')return linked?{state:'connected',tier:'Fixture'}:{state:'idle'};
    logins++;
    await tick();onLink(verification.href);
    await new Promise(resolve=>{release=resolve;if(signal.aborted)resolve();else signal.addEventListener('abort',resolve,{once:true});});
    linked=!signal.aborted;
    return linked?{state:'connected',tier:'Fixture'}:{state:'failed'};
  },timeout);
  return {manager,count:()=>logins,complete:()=>release()};
}

test('only the initiating browser can reopen or cancel a pending subscription sign-in',async()=>{
  const {manager,count,complete}=controlled();
  assert.deepEqual(await manager.status('macbook'),{state:'idle'});
  assert.equal(manager.start('macbook').state,'starting');
  manager.start('macbook');assert.deepEqual(manager.start('other'),{state:'busy'});
  await tick();assert.equal((await manager.status('macbook')).url,verification.href);
  assert.deepEqual(await manager.status('other'),{state:'busy'});assert.deepEqual(manager.cancel('other'),{state:'busy'});
  complete();await tick();assert.deepEqual(await manager.status('macbook'),{state:'connected',tier:'Fixture'});assert.equal(count(),1);
});

test('cancellation and expiry remove the link and wait for the CLI to exit before another start',async()=>{
  const {manager,count}=controlled(35);
  manager.start('first');await tick();assert.deepEqual(manager.cancel('first'),{state:'cancelled'});
  assert.deepEqual(manager.start('second'),{state:'busy'});await tick();
  manager.start('second');await wait(65);
  assert.deepEqual(await manager.status('second'),{state:'expired'});assert.equal(count(),2);
});
