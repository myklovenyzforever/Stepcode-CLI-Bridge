/** One Codex MCP connection owns the native child control and its loopback panel. */
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { existsSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { BRIDGE_INFO, PLUGIN_ROOT, isProcessAlive, readJsonSafeSync as read, writeJsonAtomicSync as write } from '../lib/paths.mjs';
import { data, files } from '../desktop/launcher.mjs';
import { CodexSelection } from './threads.mjs';
import { HubClient } from '../mcp/hub-client.mjs';
import { startPanel } from './panel.mjs';

const file = name => join(data, 'codex-' + name + '.json');
const lock = file('owner'), status = file('status'), prefs = file('scopes'), control = file('request');
const config = file('ui');
export const codexEnabled = () => process.platform === 'win32' && read(config)?.enabled === true;
export function codexStatus() {
  const owner = read(lock);
  const info = read(status);
  const running = Boolean(owner?.pid && isProcessAlive(owner.pid) && owner.pid === info?.pid);
  return { enabled: codexEnabled(), running, visible: running && info.visible,
    ...(running ? { scope: info.scope, uiStyle: info.uiStyle, lifetime: info.lifetime, active: info.active, panel: info.panel, error: info.error, version: info.version } : {}) };
}

export const ownsCodexWindow = () => read(lock)?.pid === process.pid;

export function requestCodexPanel() {
  if (codexEnabled()) write(control, { at: Date.now() });
}

export async function configureCodex(action, cid) {
  if (action === 'on' || action === 'off') {
    if (action === 'on') {
      if (process.platform !== 'win32') throw new Error('Codex 窗口控件需要 Windows。');
      if (read(files.desktop)?.enabled) write(files.desktop, { enabled: false });
      const client = new HubClient({ role: 'codex-install' });
      try {
        const show = body => client.callApi('/api/capsule-visibility', { method: 'POST', body: { ...body, visible: true } });
        await show({ scope: 'all' });
        if (cid) await show({ scope: 'conversation', conversationId: cid });
      } finally { client.unregisterClient(); }
    }
    write(config, { enabled: action === 'on' });
    if (action === 'on' && !codexStatus().running) {
      // An installed update does not reload older stdio connections. Bind this one-time
      // handover to the open Store app only. Future starts use the new MCP entry.
      const app = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        "(Get-Process -Name ChatGPT -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.Path -like '*\\WindowsApps\\OpenAI.Codex_*' } | Select-Object -First 1).Id"],
      { encoding: 'utf8', windowsHide: true, timeout: 4000 });
      const pid = Number(app.stdout);
      if (Number.isSafeInteger(pid) && pid > 0 && !codexStatus().running) {
        const child = spawn(process.execPath, [join(PLUGIN_ROOT, 'codex', 'session.mjs'), String(pid)],
          { windowsHide: true, detached: true, stdio: 'ignore', cwd: data });
        child.unref();
        for (let i = 0; i < 30 && !codexStatus().visible; i++) await new Promise(resolve => setTimeout(resolve, 180));
      }
    }
  } else if (action === 'panel') requestCodexPanel();
  else if (action !== 'status') throw new Error('codex-ui on|off|panel|status');
  console.log(JSON.stringify(codexStatus()));
}

export function capsuleView(state, uiStyle) {
  const cid = state.conversationId, eff = state.effectiveDefaults, q = state.quota || {};
  const job = state.activeJobs.find(j => j.conversationId === cid);
  const speed = job && (job.liveTokPerSec || job.avgTokPerSec || 0);
  const sec = job && Math.max(0, Math.floor(job.durationMs / 1000) || 0);
  const pct = q.primary?.remainingPercent;
  const auto = !job && (eff.agentAutoModel || eff.model === '__agent_auto__');
  return {
    style: uiStyle === 'agy' ? 'agy' : 'codex',
    cid, enabled: Boolean(state.stepcodeAccess.enabled),
    visible: Boolean(state.settings.enableWindowOverlay && !state.conversationStates?.[cid]?.capsuleHidden),
    model: auto ? '按需分配' : String(job?.model || eff.model || 'StepCode').split('/').at(-1).slice(0, 100),
    effort: !job && eff.agentAutoReasoningEffort ? '按需≤' + (eff.maxAutoReasoningEffort || 'max') :
      job?.reasoningEffort || eff.reasoningEffort || '默认',
    job: job ? sec + 's · ' + Number(speed).toFixed(1) + ' t/s' : '',
    quota: uiStyle !== 'agy' && q.quotaStatus === 'no_cost_endpoint' ? '' :
      q.error ? '异常' : q.unlimited ? '无限' : pct != null ? pct + '%' : String(q.remaining ?? '--'),
    theme: state.settings.uiTheme || 'auto', dark: state.settings.uiTheme === 'dark',
  };
}

function acquire() {
  if (existsSync(lock)) {
    const previous = read(lock);
    if (previous?.pid && isProcessAlive(previous.pid)) return false;
    if (!previous && Date.now() - statSync(lock).mtimeMs < 5000) return false;
    rmSync(lock, { force: true });
  }
  try { writeFileSync(lock, JSON.stringify({ pid: process.pid }), { flag: 'wx', mode: 0o600 }); return true; }
  catch { return false; }
}

export function attachCodex(hub, lifetime = 'mcp') {
  let timer, running = false, closed = false, panel, native, lastView, lastOutput;
  let opening = 0, selected = 0, busy = false, lastRequest = 0, viewId;
  const state = { pid: process.pid, lifetime, version: BRIDGE_INFO.version, visible: false, active: false, panel: false };
  let saved, selection, registered;
  const current = () => selection.snapshot.current;
  const summary = () => ({ ...selection.snapshot, uiStyle: saved.uiStyle || 'codex' });
  function observe(title) {
    if (!selection.observe(title)) return;
    registered = lastView = viewId = null;
    state.scope = selection.snapshot.reason || 'thread';
    state.conversationId = current()?.conversationId || null;
    send({ visible: false });
  }
  function style(uiStyle) {
    const next = { ...saved, uiStyle };
    write(prefs, next);
    saved = next;
  }
  function save() {
    const out = JSON.stringify(state);
    if (out !== lastOutput && running) {
      try { write(status, state); lastOutput = out; } catch { /* retry on next poll */ }
    }
  }
  function send(obj) {
    if (native && native.stdin.writable) native.stdin.write(JSON.stringify(obj) + '\n');
  }
  function release() {
    if (!running) return;
    running = false;
    native?.stdin.end();
    native = undefined;
    panel?.close(); panel = undefined;
    selection.threads.close();
    try { if (read(lock)?.pid === process.pid) rmSync(lock, { force: true }); } catch { /* stale owner is checked at startup */ }
  }
  function stop() { closed = true; clearTimeout(timer); release(); }
  async function action(line) {
    if (!running) return;
    const [name, arg] = line.split(' ');
    if (name === 'scope') {
      observe(JSON.parse(line.slice(6)));
    } else if (name === 'visible' || name === 'hidden') {
      state.visible = name === 'visible';
      state.active = state.visible && line.endsWith(' active');
    } else if (name === 'error') {
      state.error = arg; opening = 0;
    } else if (name === 'selected') {
      selected = Date.now();
    } else if (name === 'panel') {
      if (!panel || opening) return;
      state.error = null;
      selected = 0;
      opening = Date.now();
      send({ url: panel.open() });
    } else if (['access', 'quota'].includes(name) && !busy && lastView && arg === viewId && current()?.conversationId === lastView.cid) {
      const conversationId = lastView.cid;
      busy = true;
      try {
        if (name === 'access') await hub.callApi('/api/access', { method: 'POST', body: { conversationId, enabled: !lastView.enabled } });
        else await hub.callApi('/api/refresh', { method: 'POST', body: { conversationId } });
      } finally { busy = false; }
    }
    save();
  }
  async function start() {
    if (!acquire()) return;
    running = true;
    lastOutput = lastView = null;
    opening = selected = 0;
    saved = read(prefs, {});
    selection = new CodexSelection(); registered = null;
    Object.assign(state, { visible: false, active: false, error: null, panel: false });
    state.scope = 'waiting'; state.conversationId = null;
    panel = await startPanel(hub, { read: summary, style, history: groups => selection.history(groups) });
    if (closed || !running) { panel.close(); return; }
    const child = native = spawn('powershell.exe', ['-NoLogo','-NoProfile','-NonInteractive','-STA','-File',join(PLUGIN_ROOT,'codex','host.ps1')],
      { windowsHide: true, stdio: ['pipe','pipe','pipe'] });
    child.stdin.on('error', () => {});
    child.on('error', () => { if (native === child) release(); });
    child.on('close', () => { if (native === child) release(); });
    child.stderr.on('data', () => { state.error = 'windows-control'; save(); });
    createInterface({ input: child.stdout }).on('line', line => {
      if (native === child) void action(line).catch(() => { state.error = 'action'; });
    });
    save();
  }
  async function tick() {
    if (closed) return;
    try {
      if (!codexEnabled()) { release(); return; }
      if (!running) await start();
      if (!running) return;
      if (read(lock)?.pid !== process.pid) { release(); return; }
      if (Date.now() - selection.lastSeen > 2400) observe(null);
      const target = selection.snapshot;
      const cid = target.current?.conversationId || '';
      if (cid && registered !== target) {
        const { title, workspacePath } = target.current;
        await hub.callApi('/api/window', { method: 'POST', body: {
          windowId: 'stepcode-codex', host: 'codex', conversationId: cid, conversationTitle: title, workspacePath,
        }, timeoutMs: 3000 });
        if (!running || selection.snapshot !== target) return;
        registered = target;
      }
      const snapshot = await hub.callApi('/api/state?view=capsule&conversationId=' + encodeURIComponent(cid), { timeoutMs: 4000 });
      if (!running || selection.snapshot !== target) return;
      const view = { ...capsuleView(snapshot, saved.uiStyle), busy };
      if (!cid) Object.assign(view, { enabled: false, model: target.reason === 'ambiguous' ? '同名对话' : '等待对话',
        effort: '—', quota: view.style === 'agy' ? '--' : '', job: '' });
      state.uiStyle = view.style;
      if (JSON.stringify(view) !== JSON.stringify(lastView)) {
        if (view.cid !== lastView?.cid || view.enabled !== lastView?.enabled) viewId = randomUUID();
        lastView = view;
        send({ ...view, cid: viewId });
      }
      const request = read(control);
      if (request?.at > lastRequest && Date.now() - request.at < 6000 && state.active) {
        lastRequest = request.at;
        await action('panel');
      }
      const seen = panel.seen;
      // A restored workspace tab can still point at the previous MCP connection.
      if (opening && selected && seen < opening && Date.now() - selected > 2200 && state.active) {
        selected = 0;
        opening = Date.now();
        send({ url: panel.open(), fresh: true });
      }
      if (opening && seen >= opening) { state.error = null; opening = 0; }
      if (opening && Date.now() - opening > 6000) { opening = 0; state.error = 'panel-timeout'; }
      state.panel = seen > Date.now() - 4000;
      save();
    } catch {
      if (running && !native) release();
      if (running) { state.error = 'reconnecting'; send({ visible: false }); lastView = null; }
    } finally {
      if (!closed) timer = setTimeout(tick, running ? (lastView?.job ? 400 : 550) : 2500);
    }
  }
  void tick();
  return stop;
}
