'use client';

import {useCallback,useEffect,useRef,useState} from 'react';
import type {CursorSignInView} from '../../../../../scripts/cursor-grok/browser-sign-in.mjs';

const endpoint='/api/settings/cursor-sign-in';
const labels={idle:'Use the Cursor account that holds your subscription.',starting:'Requesting a sign-in link…',
  waiting:'Complete sign-in on Cursor, then return to this tab.',busy:'Another browser or terminal is connecting Cursor.',
  expired:'The sign-in link expired. Start again for a new link.',cancelled:'Sign-in cancelled.',
  failed:'Pritha could not verify the account. Check the status or try again.',uninstalled:'The Cursor CLI is unavailable on this instance.'};

export function CursorAccountSignIn({onConnected}:{onConnected?:()=>void}){
  const [view,setView]=useState<CursorSignInView|null>(null),[pending,setPending]=useState(false),[error,setError]=useState(false);
  const current=useRef<AbortController|null>(null),wasConnected=useRef(false),connected=useRef(onConnected);
  useEffect(()=>{connected.current=onConnected;},[onConnected]);
  const request=useCallback(async(action?:'start'|'cancel')=>{
    current.current?.abort();
    const controller=new AbortController();current.current=controller;setPending(true);setError(false);
    try{
      if(action==='start'){
        const prepared=await fetch(endpoint,{method:'POST',cache:'no-store',credentials:'same-origin',signal:controller.signal,
          headers:{'X-Pritha-Cursor-Action':'prepare'}});
        if(!prepared.ok)throw new Error();
      }
      const response=await fetch(endpoint,{method:action?'POST':'GET',cache:'no-store',credentials:'same-origin',signal:controller.signal,
        headers:action?{'X-Pritha-Cursor-Action':action}:undefined});
      if(!response.ok)throw new Error();
      const next:CursorSignInView=await response.json();
      if(controller.signal.aborted)return;
      setView(next);
      if(next.state==='connected' && !wasConnected.current)connected.current?.();
      wasConnected.current=next.state==='connected';
    }catch{if(!controller.signal.aborted)setError(true);}
    finally{if(!controller.signal.aborted)setPending(false);}
  },[]);
  useEffect(()=>{void request();return ()=>current.current?.abort();},[request]);
  useEffect(()=>{
    if(pending || error || !['starting','waiting','busy'].includes(view?.state??''))return;
    const timer=window.setTimeout(()=>void request(),1800);
    return ()=>window.clearTimeout(timer);
  },[view,pending,error,request]);
  const waiting=view?.state==='waiting' && view.expiresAt>Date.now();
  const canStart=view && ['idle','failed','expired','cancelled'].includes(view.state);
  const text=view?.state==='connected'?(view.tier?'Connected · '+view.tier:'Cursor account connected.'):
    view?labels[view.state]:'Checking the Cursor account…';
  return <div className="settings-section-stack">
    <div className="settings-rowline"><div><strong>Cursor / Grok Build account</strong><span role="status">{text}</span></div>
      {canStart && !error?<button className="outline-button" type="button" disabled={pending} onClick={()=>void request('start')}>Connect Cursor</button>:null}
      {view?.state==='waiting' && waiting && !error?<a className="outline-button" href={view.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Open Cursor in this browser</a>:null}
    </div>
    {view?.state==='starting' || view?.state==='waiting'?<div><button className="outline-button" type="button" onClick={()=>void request('cancel')}>Cancel sign-in</button></div>:null}
    {error || view?.state==='failed' || view?.state==='uninstalled' || view?.state==='connected'?<div className="settings-action-row">
      {error?<span role="alert">Could not reach the account service.</span>:null}
      <button className="outline-button" type="button" disabled={pending} onClick={()=>void request()}>Check Cursor status</button></div>:null}
  </div>;
}
