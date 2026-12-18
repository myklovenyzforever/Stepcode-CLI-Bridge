/** Bind a tool call to its originating Codex chat, independently of the task directory. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { AGENT_AUTO, REASONING_EFFORTS, apiError, normalizeWindowsPath } from '../lib/paths.mjs';

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const isThread = id => typeof id === 'string' && uuid.test(id);
const clean = value => String(value || '').trim();

export function codexCaller(meta, supplied, env = process.env) {
  // The caller can be in the background. Never use the foreground window or the last job.
  const host = [meta?.['codex/thread-id'], meta?.['codex/threadId'], meta?.threadId, meta?.thread_id,
    meta?.['openai/threadId'], env.CODEX_THREAD_ID].find(isThread);
  const explicit = clean(supplied);
  if (host && explicit && host !== explicit) throw apiError('CONVERSATION_MISMATCH', '调用来源与当前 Codex 对话不一致。');
  const id = host || explicit || clean(env.STEPCODE_BRIDGE_CONVERSATION_ID);
  if (!isThread(id)) throw apiError('CONVERSATION_REQUIRED', '请从当前 Codex 终端读取 CODEX_THREAD_ID，并将它作为 conversationId 重试。');
  return id;
}

// Read only the folder and explicit display name. The first prompt is never a title fallback.
export function codexProject(id, home = process.env.CODEX_HOME || join(homedir(), '.codex')) {
  if (!isThread(id)) return {};
  let db;
  try {
    const file = readdirSync(home).filter(n => /^state_\d+\.sqlite$/.test(n))
      .sort((a,b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]))[0];
    if (file) {
      const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
      db = new DatabaseSync(join(home, file), { readOnly: true });
      const hasName = db.prepare('PRAGMA table_info(threads)').all().some(c => c.name === 'name');
      const row = db.prepare('SELECT cwd' + (hasName ? ', name' : '') + ' FROM threads WHERE id=?').get(id);
      if (row) return { title: clean(row.name), cwd: normalizeWindowsPath(row.cwd) };
    }
  } catch { /* Optional on older Node and when the local database is busy. */ }
  finally { db?.close(); }
  const index = join(home, 'session_index.jsonl');
  let title = '';
  if (existsSync(index)) try {
    for (const line of readFileSync(index, 'utf8').split('\n')) {
      if (!line.includes(id)) continue;
      try {
        const entry = JSON.parse(line);
        if (entry.id === id && clean(entry.thread_name)) title = clean(entry.thread_name);
      } catch { /* the last line can be incomplete */ }
    }
  } catch { /* The caller can still supply an absolute project path. */ }
  return { title };
}

export function canonicalProject(path) {
  if (!path || !isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
    throw apiError('WORKSPACE_REQUIRED', '请指定本机现有项目的绝对路径 cwd。');
  }
  return normalizeWindowsPath(realpathSync.native(path));
}

// The Hub scopes both the binding and the first-turn lock by conversationId.
export const CODEX_SESSION = 'codex-chat';

export function requireCodexSelection({ model, reasoningEffort }) {
  const missing = [];
  if (typeof model !== 'string' || !model.trim() || model.trim() === AGENT_AUTO) missing.push('model');
  if (!REASONING_EFFORTS.includes(reasoningEffort)) missing.push('reasoningEffort');
  if (!missing.length) return;
  const fields = missing.map(key => key === 'model' ? '模型' : '思考档位').join('和');
  throw apiError('CODEX_SELECTION_REQUIRED', `请先询问用户本次协作的${fields}，等用户明确选择后再提交。`, { missing });
}

export function codexThread(threads, conversationId, threadId) {
  const owned = Object.values(threads).filter(t => t?.conversationId === conversationId && t.threadId);
  const primary = owned.filter(t => t.sessionKey === CODEX_SESSION);
  if (threadId && !owned.some(t => t.threadId === threadId)) {
    throw apiError('THREAD_NOT_OWNED', '指定线程不属于当前 Codex 对话。');
  }
  if (primary.length > 1) throw apiError('AMBIGUOUS_THREAD', '当前 Codex 对话存在重复的主线程绑定。');
  if (primary.length) {
    if (threadId && primary[0].threadId !== threadId) {
      throw apiError('CODEX_THREAD_BOUND', '该 Codex 对话已绑定其他线程，请沿用主线程。');
    }
    return primary[0];
  }
  // Adopt the only legacy thread on its next turn. Multiple historical sessions
  // require an explicit choice, never a guess based on cwd, recency or title.
  if (threadId) return owned.find(t => t.threadId === threadId);
  if (owned.length > 1) {
    throw apiError('AMBIGUOUS_THREAD', '该对话有多个旧线程，请列出会话并让用户选择要续接的 threadId。');
  }
  return owned[0] || null;
}

export function codexTarget(args, project = codexProject(args.conversationId)) {
  const path = args.cwd || (!args.threadId && project.cwd);
  const cwd = path ? canonicalProject(isAbsolute(path) ? path : project.cwd && resolve(project.cwd, path)) : undefined;
  if (!cwd && !args.threadId) throw apiError('WORKSPACE_REQUIRED', '未识别 Codex 项目，请传入绝对路径 cwd。');
  if (args.sessionKey && args.sessionKey !== CODEX_SESSION) {
    throw apiError('CODEX_BRANCH_DISABLED', '每条 Codex 对话只绑定一个 StepCode 线程。请省略 sessionKey。');
  }
  return { cwd, sessionKey: CODEX_SESSION, codex: { title: clean(project.title).replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 70) } };
}

export function nativeTitle(title, threadId) {
  const tag = createHash('sha256').update(threadId).digest('hex').slice(0, 10);
  return (title || 'Codex') + ' · C-' + tag;
}
