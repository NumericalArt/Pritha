import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { privateStateFile } from './private-state-path.mjs';
import { NeuralDeepChatHistoryStore, ChatHistoryError } from '../neuraldeep/chat-history-store.mjs';
import { providerTurnView } from './provider-task-runtime.mjs';
import { providerChatId, isWorkspaceSessionClient } from './provider-chat-registry.mjs';
import { contextSelection, initializeHandoffs, TaskContextHandoffs } from './task-context-handoff.mjs';
export { isWorkspaceSessionClient };
import { redactPrivateTranscriptText } from './redaction.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const now = () => new Date().toISOString();
const conflict = (code, message) => { throw new ChatHistoryError(code, message); };
const dialogue = "(kind='user_message' OR (kind='assistant_message' AND coalesce(json_extract(meta,'$.message.phase'),'')!='commentary'))";
const terminal = status => ['completed', 'failed', 'interrupted'].includes(status);

export function workspaceSessionRoute(chat, transitionId, connectorId, transport) {
  const identity = [chat,transitionId,connectorId];
  if (transport === 'deepseek-harness') identity.push(transport);
  const clientId = 'handoff:' + hash(identity);
  return {clientId, chatId:providerChatId(connectorId,clientId)};
}

export function conversationText(text) {
  const clean = redactPrivateTranscriptText(text);
  if (clean === '[REDACTED_OVERSIZED_INPUT]') conflict('conversation_history_gap', 'A message exceeds the verified import limit. The original conversation is still available.');
  return clean;
}

// Bind to server-resolved paths. The ledger only needs equality and never exposes a local path.
export function conversationWorkspace(source, cwd) {
  return { project: hash(realpathSync(source)), workspace: hash(realpathSync(cwd)) };
}

export function conversationId(kind, chat, session, id) {
  if (!id || chat === session) return id;
  return kind + '_s' + hash(session).slice(0, 20) + '_' + Buffer.from(id).toString('base64url');
}

export function sourceTurnId(chat, session, id) {
  if (chat === session) return id;
  const prefix = 'turn_s' + hash(session).slice(0, 20) + '_';
  if (!id.startsWith(prefix)) conflict('conversation_segment_changed', 'Refresh the conversation before controlling this turn.');
  const native = Buffer.from(id.slice(prefix.length), 'base64url').toString('utf8');
  if (!native || conversationId('turn', chat, session, native) !== id) conflict('conversation_segment_changed', 'This turn belongs to a different session.');
  return native;
}

function identityMatches(saved, current) {
  return ['connectorId','chatId','clientThreadId','transport','runtimeId','modelId','storage','project','workspace'].every(key => saved[key] === current[key])
    && (!saved.nativeId || saved.nativeId === current.nativeId) && (!saved.account || saved.account === current.account)
    && (!saved.connectionIdentity || saved.connectionIdentity === current.connectionIdentity);
}

export class TaskConversations {
  constructor({stateRoot, file}) { this.stateRoot = stateRoot; this.file = file; this.store = null; this.handoffs = new TaskContextHandoffs(this); }
  open(create = false) {
    if (this.store) return this.store;
    const file = privateStateFile(this.stateRoot, this.file, {createDirectory:create});
    if (!file || (!create && !existsSync(file))) return null;
    for (const suffix of ['-wal','-shm','-journal']) privateStateFile(this.stateRoot, file + suffix);
    const db = new NeuralDeepChatHistoryStore({databasePath:file, instanceScope:hash(['task-conversations',realpathSync(this.stateRoot)])});
    try {
      db.transaction(() => {
        const version = db.meta('conversation_schema');
        if (version && version !== '1') throw new ChatHistoryError('conversation_schema_unsupported', 'This conversation requires a compatible reader.', 503);
        if (version) return;
        db.db.exec(`
          CREATE TABLE conversations(chat TEXT PRIMARY KEY, revision INTEGER NOT NULL, summary TEXT NOT NULL, parent_event INTEGER);
          CREATE INDEX conversations_active ON conversations(revision);
          CREATE TABLE conversation_sessions(session TEXT PRIMARY KEY, chat TEXT NOT NULL, client TEXT NOT NULL UNIQUE, identity TEXT NOT NULL, native_key TEXT UNIQUE);
          CREATE TABLE conversation_aliases(alias TEXT PRIMARY KEY, client TEXT, session TEXT NOT NULL);
          CREATE INDEX conversation_alias_client ON conversation_aliases(client);
          CREATE TABLE conversation_segments(chat TEXT NOT NULL, revision INTEGER NOT NULL, session TEXT NOT NULL, start_event INTEGER NOT NULL, end_event INTEGER, PRIMARY KEY(chat,revision));
          CREATE TABLE conversation_events(seq INTEGER PRIMARY KEY, chat TEXT NOT NULL, revision INTEGER NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL, ref TEXT, UNIQUE(chat,revision,kind,source));
          CREATE TABLE conversation_sources(session TEXT NOT NULL, source TEXT NOT NULL, chat TEXT NOT NULL, local TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL, attachments TEXT, PRIMARY KEY(session,source), UNIQUE(chat,local));
          CREATE TABLE conversation_messages(chat TEXT NOT NULL, client TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(chat,client));
          CREATE TABLE conversation_transitions(chat TEXT NOT NULL, id TEXT NOT NULL, expected INTEGER NOT NULL, destination TEXT NOT NULL, connector TEXT NOT NULL, state TEXT NOT NULL, receipt TEXT, PRIMARY KEY(chat,id));
        `);
        db.setMeta('conversation_schema','1');
      });
      db.transaction(() => initializeHandoffs(db.db));
      db.transaction(() => {
        if (!db.db.prepare('PRAGMA table_info(conversation_transitions)').all().some(column => column.name === 'transport'))
          db.db.exec('ALTER TABLE conversation_transitions ADD COLUMN transport TEXT');
      });
      db.db.exec("CREATE INDEX IF NOT EXISTS conversation_preparations ON conversation_transitions(destination) WHERE state='preparing'");
    } catch (error) { db.close(); throw error; }
    this.store = db;
    return db;
  }
  close() { this.store?.close(); this.store = null; }
  active(chat) {
    const row = this.open()?.statement(`SELECT c.revision,c.summary,s.identity FROM conversations c
      JOIN conversation_segments g ON g.chat=c.chat AND g.revision=c.revision
      JOIN conversation_sessions s ON s.session=g.session WHERE c.chat=?`).get(chat);
    return row ? {chatId:chat, revision:row.revision, session:JSON.parse(row.identity), summary:JSON.parse(row.summary)} : null;
  }
  owner(id) {
    const db = this.open();
    return db?.statement('SELECT s.chat FROM conversation_aliases a JOIN conversation_sessions s ON s.session=a.session JOIN conversations c ON c.chat=s.chat WHERE a.alias=? AND c.revision>0').get(id)?.chat
      ?? db?.statement("SELECT chat FROM conversation_transitions WHERE state='preparing' AND destination=?").get(id)?.chat ?? null;
  }
  creationOwner(client) {
    return this.open()?.statement(`SELECT s.chat FROM conversation_aliases a JOIN conversation_sessions s ON s.session=a.session
      JOIN conversations c ON c.chat=s.chat WHERE a.client=? AND c.revision>0`).get(client)?.chat ?? null;
  }
  hasConversations() {
    const db = this.open();
    return Boolean(db && (db.statement('SELECT 1 FROM conversations WHERE revision>0 LIMIT 1').get()
      || db.statement("SELECT 1 FROM conversation_transitions WHERE state='preparing' LIMIT 1").get()));
  }
  verifyDestination(chat, session) {
    const row = this.open()?.statement('SELECT chat,identity FROM conversation_sessions WHERE session=?').get(session.chatId);
    if (row && (row.chat !== chat || !identityMatches(JSON.parse(row.identity),session))) {
      conflict('conversation_session_mismatch','The destination no longer matches its saved session.');
    }
  }
  segments(chat) {
    return (this.open()?.statement('SELECT revision,session,start_event AS firstEvent,end_event AS lastEvent FROM conversation_segments WHERE chat=? ORDER BY revision').all(chat) || []).map(row=>({...row}));
  }
  checkSession(chat, session) {
    const db = this.open(true);
    const saved = db.statement('SELECT identity,chat FROM conversation_sessions WHERE session=? OR client=?').get(session.chatId,session.clientThreadId);
    if (saved && (saved.chat !== chat || !identityMatches(JSON.parse(saved.identity),session))) conflict('conversation_session_mismatch','The saved session identity does not match this conversation.');
    const nativeKey = session.nativeId ? hash([session.connectorId,session.storage,session.account,session.nativeId]) : null;
    if (nativeKey && db.statement('SELECT 1 FROM conversation_sessions WHERE native_key=? AND session!=?').get(nativeKey,session.chatId)) conflict('conversation_session_owned','This native session already belongs to a conversation.');
    const { aliases = [], ...identity } = session;
    db.statement('INSERT INTO conversation_sessions VALUES(?,?,?,?,?) ON CONFLICT(session) DO UPDATE SET identity=excluded.identity,native_key=excluded.native_key')
      .run(session.chatId,chat,session.clientThreadId,JSON.stringify(identity),nativeKey);
    for (const {chatId:alias,clientThreadId:client} of [session,...aliases]) {
      const row = db.statement('SELECT session FROM conversation_aliases WHERE alias=?').get(alias);
      if (row && row.session !== session.chatId) conflict('conversation_session_owned','This session alias already belongs to a conversation.');
      db.statement('INSERT OR IGNORE INTO conversation_aliases VALUES(?,?,?)').run(alias,client || null,session.chatId);
    }
  }
  verifyActive(chat, revision, current) {
    const db = this.open();
    const saved = this.active(chat);
    if (!saved || saved.revision !== revision) conflict('conversation_revision_conflict','Refresh the active conversation route.');
    if (!identityMatches(saved.session,current)) conflict('conversation_session_mismatch','The saved session identity has changed. Its history is still available.');
    if (saved.session.nativeId === current.nativeId && saved.session.account === current.account && saved.session.connectionIdentity === current.connectionIdentity &&
        Boolean(saved.session.consentProjectVerified) === Boolean(current.consentProjectVerified)) return;
    db.transaction(() => {
      if (this.active(chat)?.revision !== revision) conflict('conversation_revision_conflict','The route changed before the session was confirmed.');
      this.checkSession(chat,current);
    });
  }
  attempt(chat, request) {
    const row = this.open()?.statement('SELECT * FROM conversation_transitions WHERE chat=? AND id=?').get(chat,request.transitionId);
    const selection = contextSelection(request.context);
    const saved = row && this.store.statement('SELECT coalesce(o.original,p.selection) AS selection FROM handoff_selections p LEFT JOIN handoff_controls o ON o.chat=p.chat AND o.revision=? WHERE p.chat=? AND p.transition_id=?')
      .get(row.expected+1,chat,request.transitionId);
    if (row && (saved?.selection ?? null) !== (selection ? JSON.stringify(selection) : null)) conflict('idempotency_conflict','This transition was reserved with a different context selection.');
    if (row && (row.expected !== request.expectedRevision || row.destination !== request.destination.chatId || row.connector !== request.destination.connectorId ||
        (row.transport ?? null) !== (request.destination.transport ?? null)))
      conflict('idempotency_conflict','This transition ID was reserved for a different route.');
    return row?.receipt ? JSON.parse(row.receipt) : null;
  }
  reserve(chat, request, prepareWorkspace = false) {
    const db = this.open(true);
    db.transaction(() => {
      this.attempt(chat,request);
      if ((this.active(chat)?.revision ?? 1) !== request.expectedRevision) conflict('conversation_revision_conflict','The conversation has moved to another session. Refresh its route.');
      db.statement("INSERT OR IGNORE INTO conversation_transitions(chat,id,expected,destination,connector,state,transport) VALUES(?,?,?,?,?,?,?)")
        .run(chat,request.transitionId,request.expectedRevision,request.destination.chatId,request.destination.connectorId,prepareWorkspace ? 'preparing' : 'reserved',request.destination.transport ?? null);
      const selection = contextSelection(request.context);
      if (selection) db.statement('INSERT OR IGNORE INTO handoff_selections VALUES(?,?,?)').run(chat,request.transitionId,JSON.stringify(selection));
    });
  }
  beginImport(chat, source, summary) {
    const db = this.open(true);
    db.transaction(() => {
      this.checkSession(chat,source);
      if (this.active(chat)) return;
      db.statement('INSERT OR IGNORE INTO conversations(chat,revision,summary) VALUES(?,0,?)').run(chat,JSON.stringify(summary));
      db.put({chatId:chat});
    });
  }
  activate(chat, request, source, target, summary) {
    const db = this.open(true);
    return db.transaction(() => {
      const prior = this.attempt(chat,request);
      if (prior) return prior;
      const active = this.active(chat);
      if ((active?.revision ?? 1) !== request.expectedRevision || (active?.session.chatId ?? chat) !== source.chatId)
        conflict('conversation_revision_conflict','The source route changed before the session was confirmed.');
      this.checkSession(chat,source);
      this.checkSession(chat,target);
      const revision = request.expectedRevision + 1;
      const {firstEvent,boundary} = db.statement('SELECT coalesce(min(seq),0) AS firstEvent,coalesce(max(seq),0) AS boundary FROM conversation_events WHERE chat=?').get(chat);
      if (!active) db.statement('INSERT INTO conversation_segments VALUES(?,1,?,?,?)').run(chat,source.chatId,firstEvent,boundary);
      else db.statement('UPDATE conversation_segments SET end_event=? WHERE chat=? AND revision=?').run(boundary,chat,active.revision);
      const first = this.event(chat,revision,'activated',request.transitionId,target.chatId);
      db.statement('INSERT INTO conversation_segments VALUES(?,?,?,?,NULL)').run(chat,revision,target.chatId,first);
      db.statement('UPDATE conversations SET revision=?,summary=? WHERE chat=?').run(revision,JSON.stringify(summary),chat);
      const receipt = {chatId:chat,revision,connectorId:target.connectorId,transitionId:request.transitionId};
      const saved = db.statement("UPDATE conversation_transitions SET state='committed',receipt=? WHERE chat=? AND id=? AND state IN ('reserved','preparing')").run(JSON.stringify(receipt),chat,request.transitionId);
      if (!saved.changes) conflict('conversation_transition_missing','The transition reservation is missing.');
      return receipt;
    });
  }
  event(chat, revision, kind, source, ref) {
    const row = this.store.statement('INSERT OR IGNORE INTO conversation_events(chat,revision,kind,source,ref) VALUES(?,?,?,?,?)').run(chat,revision,kind,source,ref);
    return Number(row.lastInsertRowid);
  }
  known(session, source) { return this.open()?.statement('SELECT status,revision FROM conversation_sources WHERE session=? AND source=?').get(session,source) ?? null; }
  pinMessage(chat, revision, client) {
    const db = this.store;
    if (!client) return;
    db.statement('INSERT OR IGNORE INTO conversation_messages VALUES(?,?,?)').run(chat,client,revision);
    if (db.statement('SELECT revision FROM conversation_messages WHERE chat=? AND client=?').get(chat,client).revision !== revision)
      conflict('conversation_message_already_routed','This message belongs to an earlier segment. Refresh its original result.');
  }
  sourceCount(session) { return this.store.statement('SELECT count(*) AS n FROM conversation_sources WHERE session=?').get(session).n; }
  saveTurn(chat, revision, session, source, turn, bodies, {provisional=false, usage=null} = {}) {
    const db = this.store;
    db.transaction(() => {
      const row = db.statement('SELECT revision FROM conversations WHERE chat=?').get(chat);
      if (!row || (row.revision || 1) !== revision) conflict('conversation_revision_conflict','This history update belongs to an earlier segment.');
      const previous = this.known(session,source);
      if (previous && (previous.revision !== revision || terminal(previous.status) || provisional)) return;
      const {attachments,...userMessage} = turn.userMessage;
      const local = turn.turnId;
      this.pinMessage(chat,revision,turn.clientMessageId);
      db.statement(`INSERT INTO conversation_sources VALUES(?,?,?,?,?,?,?) ON CONFLICT(session,source)
        DO UPDATE SET status=excluded.status,attachments=excluded.attachments`).run(session,source,chat,local,revision,provisional ? 'accepted' : turn.status,attachments ? JSON.stringify(attachments) : null);
      db.putTurn(chat,{...turn,userMessage,items:[]});
      for (const item of turn.items) db.putItem(chat,local,item,bodies.get(item.id));
      this.event(chat,revision,'sent',turn.clientMessageId || source,local);
      if (turn.status !== 'queued') this.event(chat,revision,'accepted',source,local);
      if (provisional) return;
      if (usage && Object.keys(usage).length) this.event(chat,revision,'usage',source,JSON.stringify(usage));
      if (turn.error?.code === 'provider_process_exit_unconfirmed') this.event(chat,revision,'unknown',source,local);
      else if (terminal(turn.status)) this.event(chat,revision,turn.status === 'interrupted' ? 'cancelled' : 'result',source,local);
    });
  }
  observe(chat, revision, kind, source, ref) {
    const db = this.open();
    if (db) db.transaction(() => { if (this.active(chat)?.revision === revision) this.event(chat,revision,kind,source,ref); });
  }
  present(chat,raw) {
    const turn = providerTurnView(raw);
    const row = this.store.statement(`SELECT t.sequence,s.attachments,s.revision,json_extract(i.identity,'$.connectorId') AS connector
      FROM turns t JOIN conversation_sources s ON s.chat=t.chat AND s.local=t.id
      JOIN conversation_sessions i ON i.session=s.session WHERE t.chat=? AND t.id=?`).get(chat,turn.turnId);
    const messages = this.dialoguePage(chat,turn.turnId,Number.MAX_SAFE_INTEGER,3);
    turn.items = messages.data;
    turn.conversation = {order:row.sequence,revision:row.revision,connectorId:row.connector,earlierMessages:messages.nextCursor};
    if (row.attachments) turn.userMessage.attachments = JSON.parse(row.attachments);
    return turn;
  }
  turn(chat,id) {
    const raw = this.open()?.turn(chat,id,{compact:true});
    return raw ? this.present(chat,raw) : null;
  }
  historyPage(chat,cursor,limit) {
    const db = this.open(), page = db.turnsPage(chat,{cursor,limit,project:raw=>this.present(chat,raw)});
    return {...page,sourceMode:'compatibility'};
  }
  dialoguePage(chat,turn,before,limit) {
    const db = this.store;
    const rows = db.statement(`SELECT id,sequence FROM items WHERE chat=? AND turn_id=? AND sequence<? AND ${dialogue}
      ORDER BY sequence DESC LIMIT ?`).all(chat,turn,before,limit+1);
    const data = rows.slice(0,limit).map(row=>db.item(chat,row.id)).reverse();
    const nextCursor = rows.length > limit ? 'dialogue:' + db.sign(chat,'dialogue',{turn,before:rows[limit-1].sequence}) : null;
    return {data,nextCursor};
  }
  items(chat,turn,cursor,activity) {
    const db = this.open();
    if (!cursor.startsWith('dialogue:')) return db.itemsPage(chat,turn,cursor,activity);
    const position = db.cursor(chat,cursor.slice(9),'dialogue');
    if (activity || position.turn !== turn || !Number.isSafeInteger(position.before)) conflict('history_cursor_expired','Reload the messages in this turn.');
    return this.dialoguePage(chat,turn,position.before,10);
  }
  content(chat,item,cursor) { return this.open().content(chat,item,cursor); }
  updateSummary(chat, revision, summary) {
    this.store.statement(`UPDATE conversations SET summary=json_set(?, '$.archived',json(iif(json_extract(summary,'$.archived'),'true','false')),
      '$.status',iif(json_extract(summary,'$.archived'),'archived',?))
      WHERE chat=? AND revision=?`).run(JSON.stringify(summary),summary.status,chat,revision);
  }
  setArchived(chat,revision,archived) {
    const row = this.store.statement(`UPDATE conversations SET summary=json_set(summary,'$.archived',json(?),'$.status',?)
      WHERE chat=? AND revision=? RETURNING summary`).get(archived ? 'true' : 'false',archived ? 'archived' : 'idle',chat,revision);
    if (!row) conflict('conversation_revision_conflict','Refresh the conversation before changing its visibility.');
    return JSON.parse(row.summary);
  }
  list({group,archived,search,view,cursor,limit = 50}) {
    if (view === 'legacy') return {data:[],nextCursor:null};
    const offset = Number(cursor || 0);
    if (!Number.isSafeInteger(offset) || offset < 0) throw new ChatHistoryError('invalid_cursor','Reload the thread list.',400);
    const rows = this.store.statement(`SELECT summary FROM conversations WHERE revision>0 AND json_extract(summary,'$.archived')=?
      AND (?='all' OR json_extract(summary,'$.group')=?) AND instr(lower(json_extract(summary,'$.title') || ' ' || json_extract(summary,'$.preview')),lower(?))>0
      ORDER BY json_extract(summary,'$.pinned') DESC,json_extract(summary,'$.updatedAt') DESC,chat LIMIT ? OFFSET ?`).all(archived ? 1 : 0,group || 'all',group || 'all',String(search || '').trim(),limit+1,offset);
    return {data:rows.slice(0,limit).map(row=>JSON.parse(row.summary)),nextCursor:rows.length>limit ? String(offset+limit) : null};
  }
}
