/** Independent desktop shell, isolated from every host renderer. */
import { app, BrowserWindow, Menu, Tray, nativeImage, ipcMain, protocol, screen, session } from 'electron';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { appendFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { BRIDGE_INFO, PLUGIN_ROOT, ensureDirSync, readJsonSafeSync, writeJsonAtomicSync } from '../lib/paths.mjs';
import { HubClient } from '../mcp/hub-client.mjs';
import { data, files } from './launcher.mjs';
import { desktopProtocol, placement, rememberScope } from './window.mjs';

const home = join(data, 'desktop-profile');
ensureDirSync(home);
app.setPath('userData', home);
app.setName(BRIDGE_INFO.title);
if (process.platform === 'win32') app.setAppUserModelId('Stepcode.CLI.Bridge');
const action = process.argv.find(value => value.startsWith('--bridge-action='))?.split('=')[1] || 'auto';
if (!app.requestSingleInstanceLock({ action })) app.exit(0);
else {
  protocol.registerSchemesAsPrivileged([{ scheme: 'stepbridge', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
  app.whenReady().then(start).catch(error => { log(error); app.quit(); });
}

function log(error) {
  appendFileSync(join(data, 'ui-error.log'), new Date().toISOString() + ' ' + String(error?.stack || error) + '\n', { mode: 0o600 });
}

function logo() {
  const pixels = Buffer.alloc(32 * 32 * 4);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const on = [[13,6],[20,6],[13,13],[13,20],[6,20]].some(([l,t]) => x >= l && x < l+6 && y >= t && y < t+6);
    const color = on ? 255 : 22;
    pixels.set([color, color, color, Math.hypot(x-15.5, y-15.5) <= 15.5 ? 255 : 0], (y*32+x)*4);
  }
  return nativeImage.createFromBitmap(pixels, { width: 32, height: 32 });
}

async function start() {
  const hub = new HubClient({ role: 'desktop' });
  const prefs = readJsonSafeSync(files.position, {});
  const save = () => writeJsonAtomicSync(files.position, prefs);
  const icon = logo();
  const tray = new Tray(icon);
  const partition = session.fromPartition('stepcode-local');
  partition.protocol.handle('stepbridge', desktopProtocol(hub));
  const mayCopy = (wc, permission) => permission === 'clipboard-sanitized-write' && wc?.getURL().startsWith('stepbridge://app/');
  partition.setPermissionRequestHandler((wc, permission, done) => done(Boolean(mayCopy(wc, permission))));
  partition.setPermissionCheckHandler((wc, permission) => Boolean(mayCopy(wc, permission)));
  partition.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'file://*/*'] }, (_req, done) => done({ cancel: true }));
  function create(options) {
    const win = new BrowserWindow({ icon, show: false, autoHideMenuBar: true, ...options,
      webPreferences: { session: partition, backgroundThrottling: false, sandbox: true, contextIsolation: true, nodeIntegration: false,
        preload: join(PLUGIN_ROOT, 'desktop', 'preload.cjs') } });
    win.removeMenu();
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.webContents.on('will-attach-webview', event => event.preventDefault());
    win.webContents.on('render-process-gone', (_event, info) => log('Renderer: ' + info.reason));
    return win;
  }

  const pill = create({ title: 'StepCode 悬浮胶囊', width: 300, height: 32, transparent: true,
    frame: false, hasShadow: false, alwaysOnTop: true, resizable: false, maximizable: false,
    skipTaskbar: true, fullscreenable: false, backgroundColor: '#00000000' });
  pill.setMinimumSize(1, 1);
  pill.setAlwaysOnTop(true, 'floating');
  let panel, tracker, host, timer, lastState, lastSignal = 0;
  let foreground = true, tracking = false, quitting = false, requesting = false, rerun = false;
  let width = 300, bottom = false, desired, lastSummary, lastPill, latest, saveTimer;
  // Report the conversation actually drawn by the renderer, even when the host is in the background.
  let drawn, savedSession;
  function saveSession() {
    if (quitting) return;
    const status = { pid: process.pid, version: BRIDGE_INFO.version, visible: pill.isVisible(), drawn };
    const key = JSON.stringify(status);
    if (savedSession === key) return;
    writeJsonAtomicSync(files.session, status);
    savedSession = key;
  }
  pill.on('show', saveSession);
  pill.on('hide', saveSession);
  let recent = prefs.recent || [];
  if (!recent.length) recent = [{ conversationId: 'desktop', client: 'StepCode' }];
  function current() { return recent.find(entry => entry.conversationId === prefs.pinned) || recent[0]; }
  function remember() {
    const item = readJsonSafeSync(files.current);
    if (!item?.conversationId || item.at === lastSignal) return;
    lastSignal = item.at;
    recent = rememberScope(recent, item, prefs.pinned);
    prefs.recent = recent;
    save();
  }
  function following() { return tracking && prefs.follow !== false; }
  function area() {
    const rect = following() && host ? host : null;
    const work = (rect ? screen.getDisplayMatching(rect) : prefs.display
      ? screen.getAllDisplays().find(d => d.id === prefs.display) || screen.getPrimaryDisplay() : screen.getPrimaryDisplay()).workArea;
    return { work, rect: rect || work };
  }
  function position() {
    const { work, rect } = area();
    const bounds = placement(rect, work, { width: Math.min(width, work.width), height: 32 }, prefs.offset, bottom);
    // Windows may round the transparent window to a taller minimum size at high DPI.
    if (desired && Object.keys(bounds).every(k => bounds[k] === desired[k])) return;
    desired = bounds;
    pill.setBounds(bounds);
  }
  pill.on('moved', () => {
    const p = pill.getBounds();
    if (!desired || (Math.abs(p.x-desired.x) <= 1 && Math.abs(p.y-desired.y) <= 1)) return;
    if (!following()) prefs.display = screen.getDisplayMatching(p).id;
    const { rect } = area();
    prefs.offset = { x: p.x - rect.x - (rect.width - p.width)/2,
      y: p.y - (bottom ? rect.y + rect.height - p.height - 14 : rect.y + 6) };
    desired = p;
    save();
  });
  function display() {
    if (quitting) return;
    const visible = lastState && lastState.conversationId === current().conversationId &&
      lastState.settings.enableWindowOverlay && lastState.settings.capsuleDockMode !== 'sidebar' &&
      !lastState.conversationStates?.[lastState.conversationId]?.capsuleHidden &&
      (!following() || foreground || panel?.isFocused());
    if (!visible) { if (pill.isVisible()) pill.hide(); return; }
    position();
    if (!pill.isVisible()) pill.showInactive();
  }
  function sendSummary() {
    if (!panel || panel.webContents.isLoading()) return;
    const summary = { current: current(), recent, pinned: prefs.pinned, following: following(), tracking };
    const key = JSON.stringify(summary);
    if (key !== lastSummary) { lastSummary = key; panel.webContents.send('bridge-view', summary); }
  }
  function page(path) {
    return 'stepbridge://app' + path + '?conversationId=' + encodeURIComponent(current().conversationId);
  }
  function showPanel() {
    if (panel) { if (panel.isMinimized()) panel.restore(); panel.show(); panel.focus(); sendSummary(); return; }
    const { work } = area();
    const w = Math.min(work.width, prefs.panel?.width || 490), h = Math.min(work.height, prefs.panel?.height || 820);
    const x = Math.max(work.x, Math.min(work.x + work.width - w, prefs.panel?.x ?? work.x + work.width - w - 16));
    const y = Math.max(work.y, Math.min(work.y + work.height - h, prefs.panel?.y ?? work.y + 56));
    panel = create({ x, y, width: w, height: h, minWidth: 380, minHeight: 480, title: BRIDGE_INFO.title });
    // Keep visible panels responsive, but let the shared workbench suspend polling when closed.
    panel.on('show', () => { panel.webContents.setBackgroundThrottling(false); lastSummary = null; sendSummary(); });
    panel.on('hide', () => { if (!quitting) panel.webContents.setBackgroundThrottling(true); });
    panel.on('close', e => { if (!quitting) { e.preventDefault(); panel.hide(); } });
    const changed = () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { if (!quitting && !panel.isMaximized()) { prefs.panel = panel.getBounds(); save(); } }, 300);
    };
    panel.on('moved', changed);
    panel.on('resized', changed);
    panel.once('ready-to-show', () => { panel.show(); panel.focus(); });
    panel.webContents.on('did-finish-load', () => { lastSummary = null; sendSummary(); });
    panel.loadURL(page('/')).catch(log);
  }

  async function refresh() {
    if (quitting) return;
    if (requesting) { rerun = true; return; }
    requesting = true;
    clearTimeout(timer);
    try {
      if (!readJsonSafeSync(files.desktop)?.enabled) { app.quit(); return; }
      remember();
      const cid = current().conversationId;
      const state = await hub.callApi('/api/state?view=capsule&conversationId=' + encodeURIComponent(cid), { timeoutMs: 4000 });
      remember();
      if (quitting || cid !== current().conversationId) { rerun = true; return; }
      const changed = latest !== cid;
      latest = cid;
      lastState = state;
      const nextBottom = state.settings.capsuleDockMode === 'composer';
      if (bottom !== nextBottom && lastPill) { prefs.offset = null; save(); }
      bottom = nextBottom;
      const serialized = JSON.stringify(state);
      if (lastPill !== serialized || drawn?.conversationId !== cid || drawn?.enabled !== state.stepcodeAccess.enabled) {
        lastPill = serialized;
        pill.webContents.send('bridge-view', { state });
        tray.setToolTip('StepCode · ' + (state.stepcodeAccess.enabled ? 'ON' : 'OFF') + ' · ' + state.effectiveDefaults.model);
      }
      if (changed) void hub.callApi('/api/state?view=workbench&limit=1&conversationId=' + encodeURIComponent(cid)).catch(() => {});
      display();
      sendSummary();
    } catch (err) {
      if (!quitting) { lastState = null; display(); tray.setToolTip('StepCode · 正在重新连接'); log(err); }
    } finally {
      requesting = false;
      if (!quitting) timer = setTimeout(refresh, rerun ? 10 : lastState?.activeJobs.length ? 500 : 1000);
      rerun = false;
    }
  }

  async function showCapsule() {
    remember();
    const conversationId = current().conversationId;
    await hub.callApi('/api/capsule-visibility', { method: 'POST', body: { scope: 'all', visible: true } });
    await hub.callApi('/api/capsule-visibility', { method: 'POST', body: { scope: 'conversation', conversationId, visible: true } });
    await refresh();
  }
  function command(name, value) {
    if (name === 'panel') { remember(); showPanel(); void refresh(); }
    if (name === 'on' || name === 'show') void showCapsule().catch(log);
    if (name === 'width' && Number.isFinite(value)) { width = Math.max(120, Math.min(1200, Math.ceil(value))); position(); }
    if (name === 'reset') { prefs.display = null; prefs.offset = null; save(); position(); }
    if (name === 'follow') { prefs.follow = !following(); save(); display(); sendSummary(); }
    if (name === 'scope' && (value === '' || recent.some(r => r.conversationId === value))) {
      prefs.pinned = value; save(); display(); void refresh();
    }
    if (name === 'refresh') void refresh();
    if (name === 'menu') menu().popup({ window: pill });
    if (name === 'notice') tray.setToolTip('StepCode · ' + String(value).slice(0, 85));
  }
  function menu() {
    return Menu.buildFromTemplate([
      { label: 'Stepcode-CLI-Bridge  ' + BRIDGE_INFO.version, enabled: false },
      { label: '打开独立控制面板', click: showPanel },
      { label: '显示悬浮胶囊', click: () => command('show') },
      { label: '恢复默认位置', click: () => command('reset') },
      { label: '跟随前台 Agent 窗口', type: 'checkbox', checked: following(), visible: tracking, click: () => command('follow') },
      { type: 'separator' },
      { label: '关闭桌面组件（保留 MCP）', click() { writeJsonAtomicSync(files.desktop, { enabled: false }); app.quit(); } },
    ]);
  }
  tray.on('click', showPanel);
  tray.on('right-click', () => tray.popUpContextMenu(menu()));
  ipcMain.on('bridge-command', (event, name, value) => {
    if (event.sender !== panel?.webContents && event.sender !== pill.webContents) return;
    if (event.senderFrame !== event.sender.mainFrame) return;
    if (name === 'drawn' && event.sender === pill.webContents) {
      if (value?.conversationId === latest && typeof value.enabled === 'boolean') {
        drawn = { conversationId: latest, enabled: value.enabled };
        saveSession();
      }
      return;
    }
    command(name, value);
  });
  app.on('second-instance', (_event, _args, _dir, info) => command(info.action));
  screen.on('display-metrics-changed', position);
  screen.on('display-removed', position);
  app.on('before-quit', () => {
    quitting = true;
    clearTimeout(timer); clearTimeout(saveTimer);
    tracker?.kill();
    tray.destroy();
    hub.unregisterClient();
    if (readJsonSafeSync(files.session)?.pid === process.pid) rmSync(files.session, { force: true });
  });
  remember();
  await pill.loadURL(page('/capsule'));
  if (process.platform === 'win32') {
    const hosts = (process.env.STEPCODE_BRIDGE_WINDOWS || 'chatgpt,codex,claude,cursor,code,windsurf,windowsterminal').toLowerCase().split(',');
    tracker = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', join(PLUGIN_ROOT, 'desktop', 'host.ps1')],
      { windowsHide: true, stdio: ['ignore','pipe','pipe'] });
    tracker.stderr.on('data', chunk => log(String(chunk).slice(0, 300)));
    tracker.on('error', log);
    tracker.on('close', () => { tracking = false; if (!quitting) { display(); sendSummary(); } });
    createInterface({ input: tracker.stdout }).on('line', line => {
      const [pid, name, x, y, r, b, minimized] = line.split('|');
      if (quitting || !name || !Number.isFinite(+b)) return;
      tracking = true;
      // The panel itself can be the first foreground window on a cold start.
      // Keep the last Agent rectangle while interacting with our own windows.
      if (+pid !== process.pid) {
        foreground = hosts.includes(name.toLowerCase()) && minimized === '0';
        if (foreground) host = screen.screenToDipRect(null, { x:+x, y:+y, width:r-x, height:b-y });
      }
      display(); sendSummary();
    });
  }
  if (action === 'on' || action === 'show') await showCapsule();
  else await refresh();
  if (action === 'panel') showPanel();
  saveSession();
}
