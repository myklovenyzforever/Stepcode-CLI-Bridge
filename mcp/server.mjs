#!/usr/bin/env node
/** Stepcode-CLI-Bridge. Standard newline-delimited MCP or a single JSON call. */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { BRIDGE_INFO, isAntigravity, REASONING_EFFORTS, SANDBOX_MODES } from '../lib/paths.mjs';
import { HubClient } from './hub-client.mjs';
import { desktopStatus, files, focusConversation, launchDesktop } from '../desktop/launcher.mjs';

import { nativeEnabled } from '../codex/native.mjs';
import { codexCaller, codexTarget, requireCodexSelection } from '../codex/threads.mjs';

const sidecar = isAntigravity();
let codexHost = process.env.STEPCODE_BRIDGE_HOST === 'codex' || Boolean(process.env.CODEX_THREAD_ID);
let hostName = 'CLI';
const defaultConversation = process.env.STEPCODE_BRIDGE_CONVERSATION_ID?.trim()
  || process.env.CODEX_THREAD_ID?.trim() || 'mcp-' + randomUUID();
const origin = {
  conversationId: { type: 'string', description: sidecar ? 'Current host conversation ID.'
    : 'On Codex desktop pass the current chat CODEX_THREAD_ID from the calling shell. For other clients use a stable chat ID or omit for a connection-local ID.' },
  cwd: { type: 'string', description: 'Absolute workspace directory. Pass the project path when the host launches MCP elsewhere.' },
  ...(sidecar ? { windowId: { type: 'string' }, draftId: { type: 'string' } } : {}),
};
const detail = { includeFullOutput: { type: 'boolean' }, includeDiff: { type: 'boolean' } };

const TOOLS = [
  {
    name: 'stepcode_models',
    description:
      'Check authorization and effective defaults. Request compact=false or forceRefresh=true for the full catalog and provider quotas.',
    inputSchema: {
      type: 'object',
      properties: {
        ...origin, compact: { type: 'boolean' }, ...(sidecar ? { pendingToken: { type: 'string' } } : {}),
        forceRefresh: {
          type: 'boolean',
          description: 'Set true to refresh the local catalog and fetch current provider cost/quota.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'stepcode_run',
    description:
      'Run a local StepCode CLI task. In Codex, ask the user for any missing model or reasoning effort before each new collaboration. Wait for their choice. Use ask or review for read-only work. Check stepcode_models for permissions. Supply the project cwd. Continue running jobs via stepcode_wait.',
    inputSchema: {
      type: 'object',
      properties: {
        ...origin, ...detail, confirmFullAccess: { type: 'boolean', description: 'One-run confirmation for legacy workspace-write. Full access permits commands and writes beyond cwd.' },
        prompt: {
          type: 'string',
          minLength: 1,
          description: 'Clear task prompt for StepCode. Do NOT paste huge file contents inline; use the files array instead.',
        },
        mode: {
          type: 'string',
          enum: ['code', 'ask', 'review'],
          default: 'code',
          description: 'code (uses selected sandbox), ask (read-only analysis), or review (read-only code review).',
        },
        files: {
          type: 'array',
          description: 'Optional files or line ranges to inspect/attach safely without overflowing prompt buffers.',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              startLine: { type: 'integer', minimum: 1 },
              endLine: { type: 'integer', minimum: 1 },
              focus: { type: 'string' },
            },
            required: ['path'],
          },
        },
        readableRoots: {
          type: 'array',
          items: { type: 'string' },
          description: 'Additional directories outside cwd described to the worker as extra readable roots.',
        },
        threadId: { type: 'string', description: 'In Codex omit to resume this chat. Only specify to resolve ambiguous legacy threads with the user.' },
        sessionKey: { type: 'string', description: 'Logical session key for other hosts. Omit in Codex.' },
        model: { type: 'string', description: 'Model ID. In Codex ask the user if omitted. Use a default only on explicit request.' },
        reasoningEffort: {
          type: 'string',
          enum: [...REASONING_EFFORTS],
          description: 'Reasoning level. In Codex ask the user if omitted. Use a default only on explicit request.',
        },
        sandbox: {
          type: 'string',
          enum: [...SANDBOX_MODES, 'danger-full-access'],
          description: 'Optional sandbox policy. Omit to follow the configured defaults.',
        },
        forceModel: {
          type: 'boolean',
          description: 'Set true only when the user explicitly requests overriding the UI-locked model/effort for this single call.',
        },
        waitSec: {
          type: 'integer',
          minimum: 0,
          maximum: 120,
          description: 'Foreground wait in seconds (0 to poll, maximum 120). Longer tasks return status=running with jobId.',
        },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'stepcode_wait',
    description:
      'Wait for, check live steps of, steer mid-turn, or cancel a background StepCode job returned by stepcode_run.',
    inputSchema: {
      type: 'object',
      properties: {
        ...origin, ...detail, requestId: { type: 'string', maxLength: 128 },
        jobId: { type: 'string', minLength: 1 },
        waitSec: {
          type: 'integer',
          minimum: 0,
          maximum: 120,
          default: sidecar ? 90 : 20,
          description: 'Seconds to wait before returning running status again. Use 0 to poll.',
        },
        steer: {
          type: 'string',
          description: 'Optional mid-turn steering instruction injected into the currently running turn.',
        },
        cancel: {
          type: 'boolean',
          description: 'Set true to interrupt and cancel the running StepCode job.',
        },
      },
      required: ['jobId'],
      additionalProperties: false,
    },
  },
  {
    name: 'stepcode_sessions',
    description: 'List active jobs and persistent StepCode threads, or read, compact, or close a thread. Fork is available outside Codex.',
    inputSchema: {
      type: 'object',
      properties: {
        ...origin, previewLimit: { type: 'integer', minimum: 1, maximum: 100 },
        action: {
          type: 'string',
          enum: ['list', 'preview', 'read', 'compact', 'fork', 'close'],
          default: 'list',
        },
        threadId: { type: 'string' },
        sessionKey: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'stepcode_read_slice',
    description:
      'Read a permitted local text file by line range (UTF-8 / UTF-16LE / BOM aware) with bounded output and continuation line numbers.',
    inputSchema: {
      type: 'object',
      properties: {
        ...origin, threadId: { type: 'string' }, maxBytes: { type: 'integer', minimum: 0, maximum: 49152 },
        path: { type: 'string', minLength: 1 },
        startLine: { type: 'integer', minimum: 1, default: 1 },
        endLine: { type: 'integer', minimum: 1 },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'stepcode_ui',
    description:
      'Get conversation permissions, defaults, jobs and desktop status. In Codex, open the matching local StepCode desktop thread on request.',
    inputSchema: {
      type: 'object',
      properties: {
        ...origin,
        ...(sidecar ? {} : {
          openThread: { type: 'boolean', description: 'Open this Codex chat’s saved thread in StepCode Desktop.' },
          openPanel: { type: 'boolean', description: 'Legacy alias for openThread on Codex. Other clients open their optional desktop panel.' },
        }),
      },
      additionalProperties: false,
    },
  },
];

const hubClient = new HubClient({ role: 'mcp' });

function writeResponse(payload) {
  process.stdout.write(JSON.stringify(payload).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029') + '\n');
}

function toolOk(data) {
  let text;
  // Some hosts only expose text content, including for explicit full output and thread reads.
  if (!sidecar) text = JSON.stringify(data);
  else if (data.jobId && data.status !== 'running') text = [data.header, data.replyPreview, data.diffStat, data.error].filter(Boolean).join('\n');
  else if (data.models || data.messages || data.content) text = data.models ? 'Models: ' + data.models.length :
    data.messages ? 'Thread messages: ' + data.messages.length : data.content;
  else text = JSON.stringify(data);
  return {
    content: [{ type: 'text', text }],
    structuredContent: typeof data === 'object' && data !== null ? data : { result: data },
  };
}

function toolErr(err) {
  return {
    isError: true,
    content: [{ type: 'text', text: [err.errorCode, err.message].filter(Boolean).join(' · ') }],
    structuredContent: { ok: false, error: err.message, errorCode: err.errorCode || 'REQUEST_FAILED', details: err.details },
  };
}

async function handleToolCall(name, args = {}, meta) {
  if (sidecar) return dispatch(name, args);
  // A shared daemon inherits the FIRST client's cwd. Always resolve paths in the caller.
  const follow = codexHost || Boolean(meta?.['codex/thread-id'] || meta?.['codex/threadId']);
  const conversationId = follow ? codexCaller(meta, args.conversationId) : args.conversationId?.trim() || defaultConversation;
  const params = { ...(name === 'stepcode_wait' ? { waitSec: 20 } : {}), ...args, conversationId };
  delete params.codex;
  const open = name === 'stepcode_ui' && (args.openThread === true || args.openPanel === true);
  if (follow && name === 'stepcode_run') {
    requireCodexSelection(params);
    Object.assign(params, codexTarget(params));
  } else if (args.cwd || (['stepcode_run', 'stepcode_read_slice'].includes(name) && !args.threadId)) {
    params.cwd = resolve(args.cwd || '.');
  }
  if (follow && (name === 'stepcode_sessions' || name === 'stepcode_models' || open)) params.codex = {};
  if (!follow && existsSync(files.desktop) && desktopStatus().enabled) {
    try {
      focusConversation(conversationId, hostName, params.cwd || process.cwd());
      launchDesktop(name === 'stepcode_ui' && args.openPanel === true ? 'panel' : 'auto');
    } catch (err) { console.error('[desktop]', err.message); }
  }
  const data = await dispatch(name, params);
  if (follow && name === 'stepcode_ui') {
    data.codex = { native: nativeEnabled(hubClient.dataDir), capsule: false, sidebar: false };
    if (open) data.nativeThread = await hubClient.callApi('/api/thread', { method: 'POST', body: {
      conversationId, action: 'open', codex: params.codex,
    } });
  }
  return { conversationId, ...data };
}

async function dispatch(name, args) {
  switch (name) {
    case 'stepcode_models': {
      const qs = new URLSearchParams();
      for (const k of ['conversationId', 'windowId', 'draftId', 'pendingToken', 'cwd']) if (args[k] !== undefined) qs.set(k, String(args[k] ?? ''));
      const compact = args.forceRefresh ? false : (args.compact ?? true);
      if (args.codex) qs.set('host', 'codex');
      if (args.forceRefresh) qs.set('force', '1');
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return hubClient.callApi((compact ? '/api/capability' : '/api/models') + suffix, { method: 'GET', timeoutMs: 25_000 });
    }
    case 'stepcode_run': {
      return hubClient.callApi('/api/run', { method: 'POST', body: args, timeoutMs: 145_000 });
    }
    case 'stepcode_wait': {
      return hubClient.callApi('/api/wait', { method: 'POST', body: args, timeoutMs: 145_000 });
    }
    case 'stepcode_sessions': {
      return hubClient.callApi('/api/thread', { method: 'POST', body: args, timeoutMs: 150_000 });
    }
    case 'stepcode_read_slice': {
      return hubClient.callApi('/api/read-slice', { method: 'POST', body: args });
    }
    case 'stepcode_ui': {
      const lease = await hubClient.ensureHub();
      const cid = args?.conversationId ? String(args.conversationId).trim() : '';
      const qs = new URLSearchParams({ limit: '10', view: 'monitor' });
      for (const k of ['conversationId', 'windowId', 'draftId', 'cwd']) if (args[k] !== undefined) qs.set(k, String(args[k] ?? ''));
      const state = await hubClient.callApi(`/api/state?${qs.toString()}`, { method: 'GET', timeoutMs: 15_000 });
      const allActiveJobs = Array.isArray(state.activeJobs) ? state.activeJobs : [];
      const activeJobs = cid ? allActiveJobs.filter((job) => job.conversationId === cid) : allActiveJobs;
      return {
        ...(sidecar ? { sidecarLink: 'sidecar://agy-stepcode-bridge/panel/' } : { desktop: desktopStatus() }),
        hubPid: lease.pid,
        stepcodeAccess: state.stepcodeAccess,
        settings: state.settings,
        effectiveDefaults: state.effectiveDefaults,
        activeJobs,
        otherActiveJobsCount: state.otherWindowActiveCount,
        quota: state.quota,
      };
    }
    default:
      throw new Error('Unknown Stepcode-CLI-Bridge tool');
  }
}

async function handleJsonRpc(msg) {
  if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') {
    writeResponse({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Invalid JSON-RPC request' } });
    return;
  }
  const { id, method, params } = msg;
  const hasId = id !== undefined && id !== null;

  try {
    if (method === 'initialize') {
      hostName = String(params?.clientInfo?.name || 'MCP');
      codexHost ||= /codex/i.test(hostName);
      if (!sidecar && !codexHost && existsSync(files.desktop)) {
        try {
          if (!existsSync(files.current) && desktopStatus().enabled) focusConversation(defaultConversation, hostName, process.cwd());
          launchDesktop('auto');
        } catch (err) { console.error('[desktop]', err.message); }
      }
      const protocolVersion = params?.protocolVersion || '2024-11-05';
      if (hasId) {
        writeResponse({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: BRIDGE_INFO,
          },
        });
      }
      return;
    }

    if (method === 'notifications/initialized' || method === 'initialized') {
      return;
    }

    if (method === 'ping') {
      if (hasId) writeResponse({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      if (hasId) writeResponse({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const res = await handleToolCall(toolName, toolArgs, params?._meta);
        if (hasId) writeResponse({ jsonrpc: '2.0', id, result: toolOk(res) });
      } catch (err) {
        if (hasId) writeResponse({ jsonrpc: '2.0', id, result: toolErr(err) });
      }
      return;
    }

    if (hasId) {
      writeResponse({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: 'Method not found' },
      });
    }
  } catch (err) {
    if (hasId) {
      writeResponse({
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: err?.message || 'Internal error' },
      });
    }
  }
}

function serve() {
  const pending = new Set();
  let tail = '';
  process.stdin.setEncoding('utf8');
  function accept(raw) {
    if (!raw.trim()) return;
    try {
      const task = handleJsonRpc(JSON.parse(raw));
      pending.add(task);
      void task.finally(() => pending.delete(task));
    } catch {
      writeResponse({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } });
    }
  }
  process.stdin.on('data', (chunk) => {
    const lines = (tail + chunk).split('\n');
    tail = lines.pop();
    for (const line of lines) accept(line);
  });
  process.stdin.on('end', async () => {
    accept(tail);
    await Promise.allSettled(pending);
    hubClient.unregisterClient();
  });
}

process.on('exit', () => { hubClient.unregisterClient(); });
process.on('SIGINT', () => process.exit(130));
process.on('SIGTERM', () => process.exit(143));

if (process.argv[2] === '--call') {
  try {
    let input = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) input += chunk;
    writeResponse(await handleToolCall(process.argv[3], JSON.parse(input.trim() || '{}')));
  } catch (err) {
    writeResponse(toolErr(err).structuredContent);
    process.exitCode = 1;
  }
} else {
  // Only the optional desktop adapter needs to mount a capsule at startup.
  if (sidecar) void hubClient.ensureHub().catch(() => {});
  serve();
}
