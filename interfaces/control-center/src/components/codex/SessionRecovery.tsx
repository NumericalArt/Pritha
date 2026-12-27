"use client";
import type {TransitionPreview} from '@/lib/codex-chat/types';

export function SessionRecovery({russian,executor,evidence,onSelect}:{russian:boolean;executor:string;evidence:{commands:number;lastExitCode:number|null}|null;onSelect:(choice:'replace'|'branch'|'other'|'stay')=>void}) {
  const options=russian?{
    replace:'Новая сессия Codex в этом треде',branch:'Создать ветку',other:'Выбрать другого исполнителя',stay:'Остаться у '+executor
  }:{
    replace:'New Codex session in this thread',branch:'Create a branch',other:'Choose another executor',stay:'Stay with '+executor
  };
  return <section aria-label="Session recovery"><h3>{russian?'Исходная сессия Codex недоступна':'Original Codex session unavailable'}</h3>
    <p>{russian?'Прита сохранила историю треда и подтверждённые результаты. Новая сессия получит выбранный контекст со следующим сообщением.':
      'Pritha retained the thread history and verified results. A new session receives the context you select with your next message.'}</p>
    {evidence && evidence.commands>0 && <p>{russian?'Подтверждённых результатов команд':'Verified command results'} · {evidence.commands}
      {evidence.lastExitCode!==null && ' · '+(russian?'Код выхода последней команды':'Latest exit code')+' '+evidence.lastExitCode}</p>}
    <div className="executor-actions">{(Object.keys(options) as (keyof typeof options)[]).map(id=>
      <button key={id} type="button" onClick={()=>onSelect(id)}>{options[id]}</button>)}</div></section>;
}

export function BranchFileSelection({files,review,latest=false,onChange}:{files:string[];review:NonNullable<TransitionPreview['branch']>;latest?:boolean;
  onChange:(files:string[])=>void}) {
  return <fieldset><legend>Branch workspace</legend>
    <p>{review.mode==='shared'?'Both threads will see changes in the same folder at commit '+review.head.slice(0,12):
      'Separate worktree from commit '+review.head.slice(0,12)}{latest?' · History through the latest verified turn.':''}</p>
    {review.mode==='selected' && <><p>Select the uncommitted changes to copy. Deletions apply to the branch.</p>
      <ul>{review.files.map(file=><li key={file.name}><label><input type="checkbox" checked={files.includes(file.name)}
        onChange={event=>onChange(event.target.checked?[...files,file.name]:files.filter(f=>f!==file.name))}/>{file.name} · {file.status}</label></li>)}</ul>
      {review.excluded>0 && <p>{review.excluded} ineligible file entries excluded.</p>}</>}
  </fieldset>;
}
