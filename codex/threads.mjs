/** Resolve only the foreground Codex document. A title is a lookup key, never a storage key. */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { createRequire } from 'node:module';
import { normalizeWindowsPath } from '../lib/paths.mjs';

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const isThread = id => typeof id === 'string' && uuid.test(id);
const homeDir = () => process.env.CODEX_HOME || join(homedir(), '.codex');
const clean = value => String(value || '').trim();
const reserved = /^(?:chatgpt|codex|new (?:thread|chat)|新(?:建)?(?:聊天|对话))$/i;

export function codexCaller(meta, supplied, env = process.env) {
  // Calls may come from background threads. Never infer the caller from the active window.
  const host = [meta?.['codex/thread-id'], meta?.['codex/threadId'], meta?.threadId, meta?.thread_id,
    meta?.['openai/threadId'], env.CODEX_THREAD_ID].find(isThread);
  const explicit = clean(supplied);
  if (host && explicit && host !== explicit) throw Object.assign(new Error('调用来源与当前 Codex 对话不一致。'), { errorCode: 'CONVERSATION_MISMATCH' });
  const id = host || explicit || clean(env.STEPCODE_BRIDGE_CONVERSATION_ID);
  if (!isThread(id)) throw Object.assign(new Error('请从当前 Codex 终端读取 CODEX_THREAD_ID，并将它作为 conversationId 重试。'), { errorCode: 'CONVERSATION_REQUIRED' });
  return id;
}

function entry(id, title, cwd) {
  const workspacePath = normalizeWindowsPath(cwd) || '';
  return { conversationId: id, title: clean(title), workspacePath, workspaceName: basename(workspacePath) };
}

export class CodexThreads {
  constructor(home = homeDir()) { this.home = home; }

  // The session index is the fallback for Node 20 and versions without the threads.name column.
  index() {
    const file = join(this.home, 'session_index.jsonl');
    if (!existsSync(file)) return new Map();
    const st = statSync(file);
    const key = st.mtimeMs + ':' + st.size;
    if (key === this.stamp) return this.names;
    const names = new Map();
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue;
      try {
        const { id, thread_name: title } = JSON.parse(line);
        if (isThread(id) && clean(title)) names.set(id, entry(id, title));
      } catch { /* an append can still be in flight */ }
    }
    this.stamp = key;
    return this.names = names;
  }

  database() {
    if (this.db !== undefined) return this.db;
    const file = readdirSync(this.home).filter(n => /^state_\d+\.sqlite$/.test(n))
      .sort((a,b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]))[0];
    if (!file) return null;
    let DatabaseSync;
    try { ({ DatabaseSync } = createRequire(import.meta.url)('node:sqlite')); }
    catch { return this.db = null; }
    const db = new DatabaseSync(join(this.home, file), { readOnly: true });
    try {
      const columns = db.prepare('PRAGMA table_info(threads)').all();
      if (!['id', 'name', 'cwd', 'archived', 'title'].every(k => columns.some(c => c.name === k))) {
        db.close();
        return this.db = null;
      }
      // Never load transcripts or the first prompt as a display name.
      this.lookup = db.prepare("SELECT id, cwd FROM threads WHERE archived=0 AND COALESCE(NULLIF(trim(name),''),trim(title))=? LIMIT 2");
      this.byId = db.prepare('SELECT name, cwd FROM threads WHERE id=?');
      return this.db = db;
    } catch (err) { db.close(); throw err; }
  }

  find(title) {
    title = clean(title);
    if (!title || reserved.test(title)) return { reason: 'waiting' };
    try {
      const matches = this.database() ? this.lookup.all(title).map(r => entry(r.id, title, r.cwd))
        : [...this.index().values()].filter(r => r.title === title);
      if (matches.length > 1) return { reason: 'ambiguous' };
      if (matches.length && isThread(matches[0].conversationId)) return { current: matches[0] };
      return { reason: 'waiting' };
    } catch { return { reason: 'unavailable' }; }
  }

  get(id) {
    if (!isThread(id)) return;
    try {
      if (!this.database()) return this.index().get(id);
      const row = this.byId.get(id);
      if (row && clean(row.name)) return entry(id, row.name, row.cwd);
    } catch { /* keep the stored name if the host is busy */ }
  }

  close() { this.db?.close(); this.db = undefined; }
}

/** Each foreground change invalidates in-flight panel requests, even A → B → A. */
export class CodexSelection {
  constructor(threads = new CodexThreads()) {
    this.threads = threads;
    this.snapshot = { reason: 'waiting', binding: '0' };
    this.revision = 0;
  }

  observe(title, now = Date.now()) {
    this.lastSeen = now;
    if (this.title === title && now < this.nextLookup) return false;
    this.title = title;
    const next = this.threads.find(title);
    this.nextLookup = now + (next.current ? 1800 : 450);
    if (this.snapshot.reason === next.reason &&
        this.snapshot.current?.conversationId === next.current?.conversationId &&
        this.snapshot.current?.title === next.current?.title &&
        this.snapshot.current?.workspacePath === next.current?.workspacePath) return false;
    this.snapshot = { ...next, binding: String(++this.revision) };
    return true;
  }

  history(groups) {
    return groups.map(group => {
      const id = group.conversationId;
      const meta = this.threads.get(id);
      if (meta) return { ...group, conversationTitle: meta.title, workspaceName: meta.workspaceName || group.workspaceName };
      if (/^mcp-[0-9a-f-]{36}$/i.test(id)) return { ...group, conversationTitle: '旧版连接 · ' + id.slice(-6) };
      return group;
    });
  }
}
