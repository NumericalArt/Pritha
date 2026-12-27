import {ChatHistoryError} from '../neuraldeep/chat-history-store.mjs';
import {turnWorkload} from './task-route-fit.mjs';

// Sequence numbers come only from the parent store. A null message ID selects
// the turn's first user message, including native turns with a compact header.
export function resolveBranchPoint(db,chat,{turnId,messageId,headerItemId}) {
  const unavailable=()=>{throw new ChatHistoryError('branch_point_unavailable','Choose a completed dialogue message in this thread.');};
  const row=db.statement(`SELECT t.sequence,t.meta,t.user_body,s.attachments,s.status FROM turns t
    JOIN conversation_sources s ON s.chat=t.chat AND s.local=t.id WHERE t.chat=? AND t.id=?`).get(chat,turnId);
  if(!row || !['completed','interrupted','failed'].includes(row.status))unavailable();
  const turn=JSON.parse(row.meta),user=turn.userMessage;
  // A compact native header may display a later user message. Only an actual
  // user item in this turn can disambiguate it from the canonical first user.
  if(messageId===null && headerItemId && db.statement("SELECT 1 FROM items WHERE chat=? AND turn_id=? AND id=? AND kind='user_message'").get(chat,turnId,headerItemId))
    messageId=headerItemId;
  const workload=turnWorkload({userMessage:{...user,attachments:JSON.parse(row.attachments || '[]')}});
  let message=user,body=row.user_body,itemSequence=0;
  if(messageId!==null && messageId!==user.id){
    const item=db.statement('SELECT sequence,kind,meta,body FROM items WHERE chat=? AND turn_id=? AND id=?').get(chat,turnId,messageId);
    if(!item || !['user_message','assistant_message'].includes(item.kind))unavailable();
    const meta=JSON.parse(item.meta);
    if(meta.status!=='completed' || meta.message.phase==='commentary')unavailable();
    message=meta.message;body=item.body;itemSequence=item.sequence;
    for(const entry of db.statement("SELECT meta FROM items WHERE chat=? AND turn_id=? AND sequence<=? AND id NOT GLOB 'verified_*' ORDER BY sequence").iterate(chat,turnId,itemSequence))
      workload.item(JSON.parse(entry.meta));
  }
  if(message.status!=='completed')unavailable();
  return {turnId,messageId:message.id,turnSequence:row.sequence,itemSequence,work:workload.finish(),
    role:message.role,preview:db.bodyPreview(body,180)};
}

// A child owns its own projections and cursors. Immutable text bodies can be
// shared. Turn-level facts have no message position, so only earlier whole
// turns can contribute receipts, aggregate workload or provider usage.
export function copyBranchHistory(db,parent,child,point,inheritedSession) {
  const turns=db.statement(`SELECT s.*,i.identity,t.meta,t.user_body FROM conversation_sources s
    JOIN conversation_sessions i ON i.session=s.session JOIN turns t ON t.chat=s.chat AND t.id=s.local
    WHERE s.chat=? AND t.sequence<=? ORDER BY t.sequence`);
  const inherited=new Map();
  for(const row of turns.iterate(parent,point?.turnSequence ?? Number.MAX_SAFE_INTEGER)){
    if(!['completed','interrupted','failed'].includes(row.status))throw new ChatHistoryError('workspace_handoff_unknown','Verify unfinished work before creating a branch.');
    if(!inherited.has(row.session)){
      const id=inheritedSession(row.session),{connectorId}=JSON.parse(row.identity);
      db.statement('INSERT INTO conversation_sessions VALUES(?,?,?,?,NULL)').run(id,child,id,JSON.stringify({connectorId}));
      inherited.set(row.session,id);
    }
    const cut=row.local===point?.turnId,meta=JSON.parse(row.meta);
    if(cut)Object.assign(meta,{status:'completed',completedAt:null,error:null,pendingRequestIds:[]});
    db.statement('INSERT INTO conversation_sources VALUES(?,?,?,?,?,?,?)').run(inherited.get(row.session),row.source,child,row.local,row.revision,meta.status,row.attachments);
    db.event(child,'turn',{id:row.local,meta,body:row.user_body});
    for(const item of db.statement("SELECT id,meta,body FROM items WHERE chat=? AND turn_id=? AND sequence<=? AND (?=0 OR id NOT GLOB 'verified_*') ORDER BY sequence")
      .iterate(parent,row.local,cut?point.itemSequence:Number.MAX_SAFE_INTEGER,Number(cut)))
      db.event(child,'item',{turnId:row.local,id:item.id,meta:JSON.parse(item.meta),body:item.body});
    if(meta.clientMessageId)db.statement('INSERT OR IGNORE INTO conversation_messages SELECT ?,client,revision FROM conversation_messages WHERE chat=? AND client=?')
      .run(child,parent,meta.clientMessageId);
    if(cut){
      db.statement('INSERT INTO handoff_task_work VALUES(?,?,?)').run(child,row.local,JSON.stringify(point.work));
      continue;
    }
    db.statement('INSERT INTO handoff_results SELECT ?,turn,operation,fact FROM handoff_results WHERE chat=? AND turn=? ORDER BY rowid').run(child,parent,row.local);
    db.statement('INSERT INTO handoff_observations SELECT ?,turn,operation,fact FROM handoff_observations WHERE chat=? AND turn=?').run(child,parent,row.local);
    db.statement('INSERT INTO handoff_task_work SELECT ?,turn,features FROM handoff_task_work WHERE chat=? AND turn=?').run(child,parent,row.local);
    db.statement("INSERT INTO conversation_events(chat,revision,kind,source,ref) SELECT ?,revision,kind,source,ref FROM conversation_events WHERE chat=? AND revision=? AND kind='usage' AND source=?")
      .run(child,parent,row.revision,row.source);
  }
  // Whole-thread recovery also retains deduplication pins and usage without an associated turn.
  if(!point){
    db.statement('INSERT OR IGNORE INTO conversation_messages SELECT ?,client,revision FROM conversation_messages WHERE chat=?').run(child,parent);
    db.statement("INSERT OR IGNORE INTO conversation_events(chat,revision,kind,source,ref) SELECT ?,revision,kind,source,ref FROM conversation_events WHERE chat=? AND kind='usage'").run(child,parent);
  }
}
