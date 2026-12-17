import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { capsuleWindow } from './helpers/capsule-dom.mjs';
import { startPanel } from '../codex/panel.mjs';
import { CodexSelection, CodexThreads, codexCaller } from '../codex/threads.mjs';
import { capsuleView } from '../codex/adapter.mjs';
import { desktopProtocol, placement, rememberScope } from '../desktop/window.mjs';
import { HttpBridgeServer } from '../lib/http-bridge.mjs';
import { PLUGIN_ROOT } from '../lib/paths.mjs';
import { browserReport, systemBrowser } from './helpers/browser.mjs';
import { createHub, json, listen, until, write } from './helpers/fixtures.mjs';
import { panelRoutes, servePanel } from './helpers/panel.mjs';

const read = path => readFileSync(join(PLUGIN_ROOT, path), 'utf8');
const web = 'sidecars/panel/web/';
const moduleNames = ['accounts-settings.js', 'history-threads.js', 'job-inspector.js', 'markdown-diff.js', 'state-sync.js'];

test('Sidecar serves exactly the five installed JS modules with the right MIME and caching policy', async () => {
  const panel = await servePanel(() => {});
  try {
    const manifest = read('scripts/install.mjs').match(/\bconst required\s*=\s*\[([\s\S]*?)\];/)[1];
    const required = [...manifest.matchAll(/'([^']+)'/g)].map(m => m[1]);
    assert.deepEqual(readdirSync(join(PLUGIN_ROOT, web, 'modules')).sort(), moduleNames);
    assert.deepEqual(required.filter(p => p.startsWith(web + 'modules/')).sort(), moduleNames.map(n => web + 'modules/' + n));
    for (const dir of ['tests', 'tests/helpers']) {
      for (const file of readdirSync(join(PLUGIN_ROOT, dir)).filter(n => /\.m?js$/.test(n))) assert.ok(required.includes(dir + '/' + file), file);
    }
    for (const name of moduleNames) {
      const res = await fetch(panel.url + '/modules/' + name);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'application/javascript; charset=utf-8');
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(await res.text(), read(web + 'modules/' + name));
    }
    assert.equal((await fetch(panel.url + '/modules/unlisted.js')).status, 404);
    const html = await (await fetch(panel.url)).text();
    assert.ok(html.includes('/preload.js') && html.includes('/app.js'));
    assert.ok(!html.includes('type="module"'), 'sidecar HTML must load classic script so host SafeContentFrame/proxy iframes never block ES module CORS');
    const appRes = await fetch(panel.url + '/app.js');
    assert.equal(appRes.status, 200);
    assert.equal(appRes.headers.get('content-type'), 'application/javascript; charset=utf-8');
    assert.equal(appRes.headers.get('cache-control'), 'no-store');
    const bundle = await appRes.text();
    new vm.Script(bundle, { filename: 'app.js' });
    assert.ok(!/^\s*(?:import|export)\s/m.test(bundle), 'bundled /app.js must be self-contained classic JS without ESM import/export');
    for (const name of moduleNames) assert.ok(bundle.includes('//# sourceURL=/modules/' + name), 'bundle missing ' + name);
    assert.ok(bundle.includes('__ANTIGRAVITY_SIDECAR_SEARCH__'), 'panel scope reader must support SafeContentFrame search fallback');
  } finally { await panel.close(); }
});

test('Sidecar forwards every HTTP API route with its actual verb, scope and body', async () => {
  const routes = panelRoutes((path, { method, body }) => ({ path, method, body }));
  const exposed = [...routes.keys()].filter(key => key.includes(' /api/'));
  const expected = [...read('lib/http-bridge.mjs').matchAll(/case\s+['"](\/api\/[^'"]+)['"]/g)].map(m => m[1]);
  assert.deepEqual(exposed.map(key => key.split(' ')[1]).sort(), expected.sort());
  const stopAtHub = new Proxy({}, { get() { throw new Error('reached Hub'); } });
  const daemon = new HttpBridgeServer({ hub: stopAtHub });
  for (const key of exposed) {
    const [method, path] = key.split(' ');
    const body = { conversationId: null, windowId: 'scope', label: '中 & 文' };
    const forwarded = await routes.get(key)(body);
    assert.equal(forwarded.method, method);
    if (method === 'GET') {
      const url = new URL(forwarded.path, 'http://127.0.0.1');
      assert.equal(url.pathname, path);
      assert.deepEqual(Object.fromEntries(url.searchParams), { ...body, conversationId: '' });
    } else assert.deepEqual([forwarded.path, forwarded.body], [path, body]);
    try { await daemon.dispatchApi(method, path); }
    catch (err) { assert.notEqual(err.statusCode, 404, key); }
  }
  await assert.rejects(daemon.dispatchApi('GET', '/api/unlisted'), { statusCode: 404 });
});

function luminance(hex) {
  const rgb = hex.match(/[a-f0-9]{2}/gi).map(v => parseInt(v, 16) / 255)
    .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
}

test('Node-side contrast and tab/panel contracts also run without an installed browser', () => {
  const css = read(web + 'styles.css'), html = read(web + 'index.html');
  const dark = name => luminance(css.match(new RegExp('--base-' + name + ':\\s*light-dark\\(#[a-f0-9]+,\\s*(#[a-f0-9]+)\\)', 'i'))[1]);
  const fg = dark('primary-fg');
  for (const [name, minimum] of [['primary', 6.5], ['primary-hover', 8]]) {
    assert.ok((dark(name) + .05) / (fg + .05) >= minimum);
  }
  const attrs = tag => Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(m => [m[1], m[2]]));
  const tags = [...html.matchAll(/<(?:nav|button|section)\b[^>]*>/g)].map(m => attrs(m[0]));
  assert.equal(tags.filter(t => t.role === 'tablist').length, 1);
  const tabs = tags.filter(t => t.role === 'tab');
  assert.equal(tabs.length, 3);
  assert.equal(tabs.filter(t => t.tabindex === '0' && t['aria-selected'] === 'true').length, 1);
  for (const tab of tabs) assert.ok(tags.some(p => p.role === 'tabpanel' && p.id === tab['aria-controls'] && p['aria-labelledby'] === tab.id));
  const topbar = html.match(/<header class="topbar">([\s\S]*?)<\/header>/)[1];
  assert.ok(!topbar.includes('id="more"') && !topbar.includes('id="more-actions"'), 'topbar must not contain the old more menu');
  const actionIds = ['test-connection', 'toggle-capsule', 'quick-diagnostics'];
  const positions = ['<img src="/logo.svg"', '<div class="topbar-actions"', '<h1 id="conversation-title"', '<button id="access"', '<button id="cancel-arm"']
    .map(token => topbar.indexOf(token));
  assert.ok(positions.every((position, index) => position >= 0 && (!index || position > positions[index - 1])), 'topbar controls are out of order');
  for (const id of actionIds) {
    const tag = topbar.match(new RegExp('<button id="' + id + '"[^>]*>'))[0];
    assert.ok(tag.includes('type="button"') && tag.includes('title="') && tag.includes('aria-label="'), id + ' accessible button contract');
    assert.ok(topbar.includes('id="' + id + '"'));
  }
  assert.ok(topbar.match(/id="toggle-capsule"[^>]*aria-pressed="true"/), 'capsule toggle must expose its visible state');
  assert.ok(!read(web + 'app.js').includes('more-actions'), 'app.js still references the removed popover');
  assert.ok(css.includes('.scroll-fab-group') && css.includes('--toast-height') && css.includes('.scroll-fab:hover'), 'scroll arrow styles are incomplete');
});

test('system headless browser exercises the live Sidecar and the capsule at measured widths', { timeout: 60000 }, async t => {
  const exe = systemBrowser();
  if (!exe) return t.skip('System Chrome/Edge/Chromium is unavailable');
  const costs = await listen((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ code: 200, data: { budget_pool_usages: [
      { pool_name: 'project', total: 100, used: req.url === '/team' ? 19 : 100, cost_currency: 'CNY' },
      { pool_name: 'extra', total: 10, used: 1, cost_currency: 'CNY' },
    ] } }));
  });
  t.after(costs.close);
  const { hub, home, work } = createHub(t, {}, f => {
    const config = json(join(f.home, 'models.json'));
    for (const [id, p] of Object.entries(config.providers)) Object.assign(p, { baseUrl: costs.url + '/v1',
      apiKey: 'fixture-' + id + '-model-key', costApiUrl: costs.url + (id === 'step' ? '/team' : '/self') });
    write(join(f.home, 'models.json'), config);
    write(join(f.data, 'settings.json'), { defaultSandbox: 'workspace-write', uiTheme: 'auto' });
  });
  const scope = { conversationId: 'pane', cwd: work };
  hub.setConversationAccess({ ...scope, enabled: true, workspacePath: work });
  hub.store.updateConversationState('pane', { title: '当前测试对话', workspacePath: work, workspaceName: 'TestWork' });
  hub.store.updateConversationState('other-chat', { title: '另一个历史对话', workspacePath: work, workspaceName: 'OtherWork' });
  const threadId = 'history-thread', sessionFile = join(home, 'history-thread.jsonl');
  const messages = Array.from({ length: 7 }, (_, i) => ({ role: i % 2 ? 'user' : 'assistant', content: 'message ' + i + '\n\n```js\n  value\n```' }));
  write(sessionFile, { id: threadId, file: sessionFile, messages });
  hub.store.saveThreadMeta(threadId, { ...scope, sessionFile });
  // Older than the global first page, so an all-chats view must explicitly pin it.
  hub.store.createJob({ jobId: 'old-codex-job', conversationId: 'archived-codex', cwd: work, prompt: 'early', model: 'step-5' });
  hub.store.finishJob('old-codex-job', { status: 'completed', responseText: 'done' });
  await new Promise(resolve => setTimeout(resolve, 10));
  for (let i = 0; i < 28; i++) {
    const jobId = 'history-' + String(i).padStart(2, '0');
    hub.store.createJob({ ...scope, threadId, jobId, prompt: '历史记录 ' + i, model: 'step-5' });
    hub.store.finishJob(jobId, { status: 'completed', responseText: 'done' });
  }
  hub.setConversationAccess({ conversationId: 'other-chat', enabled: true, workspacePath: work });
  for (let i = 0; i < 3; i++) {
    const jobId = 'other-history-' + i;
    hub.store.createJob({ conversationId: 'other-chat', cwd: work, jobId, prompt: '跨对话记录 ' + i, model: 'step-5' });
    hub.store.finishJob(jobId, { status: i === 0 ? 'failed' : 'completed', responseText: 'other done' });
  }
  const start = prompt => hub.startAndWaitJob({ ...scope, prompt, mode: 'review', waitSec: 0 });
  const { jobId: a } = await start('Task A [hold] [keep-running]');
  await until(() => hub.runner.jobs.get(a)?.accepted && hub.store.getActiveJob(a)?.steps.some(s => s.status === 'done' && s.kind === 'tool'), 'first running task');
  const { jobId: b } = await start('Task B [wait-for-start] [hold] [keep-running]');
  const markdown = ['# Result', '**strong** and *emphasis* STEPCODE_DESKTOP_OK _text_ __bold__', '', '<script type="text/plain">inert marker</script>',
    '[unsafe](javascript:void) [allowed](https://example.invalid/)', '', '- item', '', '| key | value |', '| --- | --- |', '| A | B |',
    '', '```js', '  sample()', '```', '', ...Array.from({ length: 14 }, (_, i) => '长回复段落 ' + (i + 1) + '：用于验证顶部和底部快捷箭头滚动控制。')].join('\n');
  const patch = ['diff --git a/file b/file', '--- a/file', '+++ b/file', '@@ -1 +1 @@', '-old', '+' + 'long'.repeat(120),
    '@@ -9 +9 @@', '-second', '+replacement', ''].join('\r\n');
  hub.store.setReply(a, markdown);
  hub.store.appendStep(a, 'tool', 'fixture step', 'verbatim step body');
  hub.store.appendFilePatch(a, { path: 'file', patch, status: 'M' });
  const calls = [], api = new HttpBridgeServer({ hub });
  let loseReceipt = true, snapshotGate, releaseSnapshots, report;
  const reported = new Promise(resolve => { report = resolve; });
  const observe = () => ({ calls, a, b, patch, defaultProvider: hub.local.config.defaultProvider,
    provider: hub.resolveEffectiveParams(scope).provider, sandbox: hub.resolveEffectiveParams(scope).sandbox,
    legacy: hub.resolveEffectiveParams(scope).legacySandboxNeedsConfirm, overlayEnabled: hub.store.getSettings().enableWindowOverlay });
  const fixtureRoutes = new Map([
    // Block every /modules/* path to prove the panel boots from the single classic /app.js bundle alone.
    ...moduleNames.map(name => ['GET /modules/' + name, () => new Response('blocked', { status: 404 })]),
    ['GET /harness', () => new Response('<!doctype html><meta charset="utf-8"><title>Bridge regression</title><iframe id="panel" style="width:460px;height:800px;border:0" src="/?conversationId=pane&windowId=pane-window"></iframe><script type="module" src="/browser-checks.js"></script>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } })],
    ['GET /browser-checks.js', () => new Response(read('tests/helpers/browser-checks.js'), { headers: { 'Content-Type': 'application/javascript' } })],
    ['GET /overlay.js', () => new Response(read('sidecars/panel/overlay-client.js'), { headers: { 'Content-Type': 'application/javascript' } })],
    ['GET /new', () => new Response('<!doctype html><meta charset="utf-8"><title>Fixture - Antigravity</title><body style="margin:0"><header data-testid="title-menu-bar" style="display:flex;width:490px;align-items:center;justify-content:flex-end"><div id="agy-codex-bridge-capsule" style="width:100px;height:24px;flex:none">Codex</div></header>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } })],
    ['GET /observations', observe],
    ['POST /control', ({ action }) => {
      if (action === 'open-worker') writeFileSync(join(home, 'accept-prompt'), '');
      else if (action === 'revise') { hub.store.setReply(a, markdown + '\n\nUpdated reply'); hub.store.upsertStep(a, 'revision-check', { label: 'extra', detail: 'updated detail' }); }
      else if (action === 'hold-state') snapshotGate = new Promise(resolve => { releaseSnapshots = resolve; });
      else if (action === 'resume-state') { snapshotGate = null; releaseSnapshots?.(); }
      else throw new Error('Unknown fixture action');
      return { ok: true };
    }],
    ['POST /report', value => { report(value); return { ok: true }; }],
  ]);
  const panel = await servePanel(async (path, { method, body }) => {
    const url = new URL(path, 'http://127.0.0.1'), query = Object.fromEntries(url.searchParams);
    if (url.pathname === '/api/state' && snapshotGate) await snapshotGate;
    if (url.pathname === '/api/steer' && body.steer === 'end before delivery') await hub.waitJob(body.jobId, { ...scope, cancel: true, waitSec: 3 });
    if (url.pathname === '/api/test-connection') {
      const value = { ok: true, message: '连接正常' };
      calls.push({ path: url.pathname, query, body, hasHistory: false });
      return value;
    }
    const value = await api.dispatchApi(method, url.pathname, query, body);
    calls.push({ path: url.pathname, query, body, unchanged: value.unchanged, deliveryState: value.deliveryState,
      revision: value.revision, undoPayload: value.undoPayload, hasHistory: 'history' in value });
    if (body?.steer === 'retry draft' && loseReceipt) {
      loseReceipt = false;
      throw Object.assign(new Error('Fixture dropped the delivery receipt'), { statusCode: 503 });
    }
    return value;
  }, fixtureRoutes);
  try {
    const report = await browserReport(exe, panel.url + '/harness', reported);
    assert.equal(report.ok, true, (report.stage || 'startup') + ': ' + (report.error || 'missing result'));
    assert.deepEqual(report.widths, [360, 400, 460]);
    assert.equal(report.layouts, 18);
    assert.ok(report.normal >= 6.5 && report.hover >= 8);
    t.diagnostic('Chromium ' + report.browser + ' · 18 layouts · Codex primary ' + report.codexContrast.toFixed(2) + ':1 · AGY dark primary ' + report.normal.toFixed(2) + ':1 / hover ' + report.hover.toFixed(2) + ':1');
  } finally { releaseSnapshots?.(); await panel.close(); }
});

test('Desktop renderer loads the shared overlay and all panel views through a private origin', async () => {
  const calls = [];
  const handler = desktopProtocol({ callApi: async (path, options) => {
    calls.push({ path, ...options });
    if (path === '/api/run') throw Object.assign(new Error('denied'), { statusCode: 403, errorCode: 'STEPCODE_DISABLED' });
    return { ok: true };
  } });
  const request = (path, opts) => handler(new Request('stepbridge://app' + path, opts));
  const panel = await request('/');
  assert.match(panel.headers.get('Content-Security-Policy'), /connect-src 'self'/);
  const html = await panel.text();
  assert.ok(html.includes('/desktop.js') && html.includes('/app.js') && !html.includes('/preload.js'));
  const script = await (await request('/app.js')).text();
  for (const name of moduleNames) assert.ok(script.includes('/modules/' + name));
  assert.match(await (await request('/capsule')).text(), /capsule\.js/);
  assert.equal(await (await request('/capsule.js')).text(), read('sidecars/panel/overlay-client.js'));
  for (const url of ['stepbridge://other/api/state', 'https://app/api/state']) {
    assert.equal((await handler(new Request(url))).status, 403);
  }
  for (const path of ['/api/unlisted', '/api/settings', '/ui-session.json', '/../../plugin.json']) {
    assert.equal((await request(path)).status, 404);
  }
  assert.equal(calls.length, 0);
  const body = { conversationId: 'chat & 1', enabled: false };
  await request('/api/state?conversationId=chat%20%26%201');
  await request('/api/access', { method: 'POST', body: JSON.stringify(body) });
  assert.deepEqual(calls.map(c => [c.method, c.path]), [['GET', '/api/state?conversationId=chat+%26+1'], ['POST', '/api/access']]);
  assert.deepEqual(calls[1].body, body);
  const error = await request('/api/run', { method: 'POST', body: '{}' });
  assert.equal(error.status, 403);
  assert.equal((await error.json()).errorCode, 'STEPCODE_DISABLED');
});

test('Desktop clamps both docks to the current display and keeps independent recent conversations', () => {
  const work = { x: -1600, y: -100, width: 1600, height: 900 }, size = { width: 304, height: 32 };
  const host = { x: -1300, y: 20, width: 1000, height: 650 };
  assert.deepEqual(placement(host, work, size), { x: -952, y: 26, ...size });
  assert.deepEqual(placement(host, work, size, { x: 120, y: 3 }, true), { x: -832, y: 627, ...size });
  assert.deepEqual(placement(host, work, size, { x: 9999, y: -9999 }), { x: -304, y: -100, ...size });
  let recent = [];
  for (let n=0; n<35; n++) recent = rememberScope(recent, { conversationId: 'id-' + n, cwd: 'same' });
  recent = rememberScope(recent, { conversationId: 'id-10', cwd: 'changed' });
  assert.equal(recent.length, 30);
  assert.equal(recent[0].cwd, 'changed');
  assert.equal(recent[1].conversationId, 'id-34');
  assert.equal(recent.filter(i => i.conversationId === 'id-10').length, 1);
  const pinned = recent.at(-1);
  const next = rememberScope(recent, { conversationId: 'overflow' }, pinned.conversationId);
  assert.ok(next.includes(pinned));
});

test('Desktop capsule applies the current scope and reports the rendered switch after every change', () => {
  const page = capsuleWindow('stepbridge://app/capsule?conversationId=first');
  const events = [];
  let send;
  Object.assign(Object.getPrototypeOf(page.document.body), {
    append(node) { this.appendChild(node); },
    prepend(node) { this.insertBefore(node, this.firstElementChild); },
  });
  Object.assign(page.context, {
    URLSearchParams, matchMedia: () => ({ matches: false }), ResizeObserver: class { observe() {} },
    stepcodeDesktop: { command: (...args) => events.push(args), listen: fn => { send = fn; } },
  });
  page.evaluate(read('desktop/client.js'));
  page.context.__AGYStepCodeBridgeConfig.brandSvg = read('assets/logo.svg');
  page.evaluate(read('sidecars/panel/overlay-client.js'));
  try {
    const get = id => page.shadow.getElementById(id);
    for (const [conversationId, enabled, stateVersion] of [['first', true, 70], ['second', false, 1], ['first', true, 71]]) {
      const uiStyle = enabled ? 'codex' : 'agy';
      send({ state: { conversationId, stateVersion, stepcodeAccess: { enabled }, activeJobs: [], settings: { uiStyle } } });
      assert.equal(get('root').dataset.uiStyle, uiStyle);
      assert.equal(get('cap-switch').getAttribute('aria-checked'), String(enabled));
      assert.ok(get('cap-btn').title.includes(conversationId));
      assert.deepEqual(JSON.parse(JSON.stringify(events.at(-1))), ['drawn', { conversationId, enabled }]);
    }
    get('cap-btn').click();
    assert.equal(events.at(-1)[0], 'panel');
  } finally { page.overlay.dispose(); }
});

test('Codex tab requires a single-use ticket and same-origin session on allowlisted routes', async t => {
  const calls = [];
  const current = { conversationId: 'cx-example' };
  let uiStyle = 'codex', binding = '1';
  const panel = await startPanel({ callApi: async (path, options) => { calls.push(path); return { ok: true }; } },
    { read: () => ({ current, binding, uiStyle }), style: value => { uiStyle = value; } });
  t.after(() => panel.close());
  const first = new URL(panel.open());
  const { origin, hash } = new URL(panel.open());
  const get = (path, headers) => fetch(origin + path, { headers });
  const post = (path, extra = {}, body = '{}') => fetch(origin + path, {
    method: 'POST', headers: { origin, 'Content-Type': 'application/json', ...extra }, body });
  const html = await get('/');
  assert.match(html.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
  assert.equal(html.headers.get('Referrer-Policy'), 'no-referrer');
  const page = await html.text();
  assert.ok(page.includes('/desktop.js') && !page.includes('/preload.js') && !page.includes(hash.slice(1)));
  assert.ok((await (await get('/desktop.js')).text()).includes('history.replaceState'));
  for (const path of ['/context', '/api/state', '/api/history', '/ui-current.json']) {
    assert.equal((await get(path)).status, 403);
  }
  const ticket = { 'X-Stepcode-Ticket': hash.slice(1) };
  assert.equal((await post('/connect', { 'X-Stepcode-Ticket': first.hash.slice(1) })).status, 403);
  assert.equal((await post('/connect', { ...ticket, origin: 'https://invalid.example' })).status, 403);
  const granted = await post('/connect', ticket);
  assert.equal(granted.status, 200);
  const auth = { 'X-Stepcode-Panel': await granted.text(), 'X-Stepcode-Binding': binding };
  assert.equal((await post('/connect', ticket)).status, 403);
  assert.equal((await get('/context', { ...auth, origin: 'http://localhost:9999' })).status, 403);
  assert.equal((await post('/api/access', { ...auth, origin: 'null' })).status, 403);
  assert.equal((await get('/api/not-listed', auth)).status, 404);
  assert.equal((await get('/../plugin.json', auth)).status, 404);
  assert.equal((await get('/capsule', auth)).status, 404);
  assert.equal((await post('/api/settings', { ...auth, 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post('/pin', auth)).status, 404);
  assert.equal((await post('/api/settings', auth, '{"conversationId":"other"}')).status, 409);
  binding = '3';
  assert.equal((await post('/api/access', auth, JSON.stringify(current))).status, 409);
  auth['X-Stepcode-Binding'] = binding;
  assert.deepEqual((await (await get('/context', auth)).json()).current, current);
  assert.equal((await post('/style', {}, '{"uiStyle":"agy"}')).status, 403);
  assert.equal((await get('/style', auth)).status, 404);
  assert.equal((await post('/style', auth, '{"uiStyle":"other"}')).status, 400);
  assert.equal(uiStyle, 'codex');
  for (const value of ['agy', 'codex']) {
    assert.equal((await post('/style', auth, JSON.stringify({ uiStyle: value }))).status, 204);
    assert.equal((await (await get('/context', auth)).json()).uiStyle, value);
  }
  assert.ok(panel.seen);
  assert.deepEqual(calls, []);
  assert.equal((await get('/api/state?conversationId=cx-example', auth)).status, 200);
  assert.equal((await post('/api/access', auth, JSON.stringify(current))).status, 200);
  assert.deepEqual(calls, ['/api/state?conversationId=cx-example', '/api/access']);
});

test('Codex stops advertising a disconnected panel for reuse and restores it on recovery', async () => {
  let wake, online = true;
  const list = { setAttribute() {} };
  const document = {
    documentElement: { dataset: {} }, body: { append() {} },
    createElement: () => list,
    querySelector: () => ({ before() {} }), addEventListener() {},
  };
  const current = { conversationId: 'example' };
  const context = {
    document, window: { dispatchEvent() {} }, Event, location: { hash: '' },
    sessionStorage: { getItem: () => 'test-panel' }, Option: class {},
    setInterval: fn => { wake = fn; },
    fetch: async () => ({ ok: online, json: async () => ({ current, binding: '1' }) }),
  };
  vm.runInNewContext(read('codex/panel.js'), context);
  await until(() => wake, 'panel connected');
  assert.equal(document.title, 'StepCode · 控制面板');
  online = false;
  wake();
  await until(() => document.documentElement.dataset.codexScope === 'waiting', 'stale panel disabled');
  assert.equal(document.title, 'StepCode · 已断开');
  online = true;
  wake();
  await until(() => document.documentElement.dataset.codexScope === 'thread', 'panel recovered');
  assert.equal(document.title, 'StepCode · 控制面板');
});

test('Codex child control reflects the scoped access, quota, visibility, model and speed', () => {
  const state = { conversationId: 'right', stepcodeAccess: { enabled: false }, settings: { enableWindowOverlay: true },
    conversationStates: { wrong: { capsuleHidden: true } }, effectiveDefaults: { model: 'a/model', reasoningEffort: 'high' },
    quota: { primary: { remainingPercent: 0 } }, activeJobs: [{ conversationId: 'wrong', model: 'wrong' }] };
  const view = capsuleView(state);
  assert.equal(view.style, 'codex');
  assert.equal(capsuleView(state, 'agy').style, 'agy');
  assert.deepEqual([view.enabled, view.visible, view.model, view.effort, view.quota, view.job], [false,true,'model','high','0%','']);
  state.activeJobs.push({ conversationId: 'right', model: 'b/active', avgTokPerSec: 11.5, durationMs: 4300 });
  assert.equal(capsuleView(state).job, '4s · 11.5 t/s');
  assert.equal(capsuleView(state).model, 'active');
  state.conversationStates.right = { capsuleHidden: true };
  assert.equal(capsuleView(state).visible, false);
});

test('Codex hides unavailable quota controls but preserves zero, retry, and classic mode', () => {
  const state = { conversationId: 'chat', settings: { enableWindowOverlay: true }, stepcodeAccess: { enabled: true },
    effectiveDefaults: { model: 'stepfun/step-5', reasoningEffort: 'max' }, activeJobs: [],
    quota: { quotaStatus: 'no_cost_endpoint' } };
  const view = capsuleView(state);
  assert.deepEqual([view.model, view.effort, view.quota], ['step-5', 'max', '']);
  assert.equal(capsuleView(state, 'agy').quota, '--');
  for (const [quota, expected] of [
    [{ primary: { remainingPercent: 0 } }, '0%'], [{ remaining: 0 }, '0'],
    [{ unlimited: true }, '无限'], [{ error: 'timeout' }, '异常'], [{ pending: true }, '--'],
  ]) assert.equal(capsuleView({ ...state, quota }).quota, expected);
});

const chatA = '11111111-1000-4000-8000-000000000001';
const chatB = '11111111-1000-4000-8000-000000000002';

test('Codex resolves the latest title, refuses ambiguous or missing chats and invalidates stale tabs', t => {
  const { home } = createHub(t);
  const index = join(home, 'session_index.jsonl');
  const line = (id, thread_name) => JSON.stringify({ id, thread_name }) + '\n';
  const rows = line(chatA, '旧标题') + line(chatA, '论文') + line(chatB, '代码');
  writeFileSync(index, rows);
  const threads = new CodexThreads(home), selection = new CodexSelection(threads);
  t.after(() => threads.close());
  assert.equal(threads.find('旧标题').current, undefined);
  assert.equal(selection.observe('论文', 1), true);
  const first = selection.snapshot;
  assert.equal(first.current.conversationId, chatA);
  assert.equal(selection.observe('代码', 2), true);
  assert.equal(selection.snapshot.current.conversationId, chatB);
  assert.equal(selection.observe('论文', 3), true);
  assert.notEqual(selection.snapshot.binding, first.binding);
  writeFileSync(index, rows + line(chatB, '论文') + '{');
  assert.equal(selection.observe('论文', 4000), true);
  assert.equal(selection.snapshot.reason, 'ambiguous');
  assert.equal(selection.snapshot.current, undefined);
  assert.equal(selection.observe(null, 4001), true);
  assert.equal(selection.snapshot.reason, 'waiting');
  const groups = selection.history([{ conversationId: chatA }, { conversationId: 'mcp-' + chatB }]);
  assert.equal(groups[0].conversationTitle, '论文');
  assert.match(groups[1].conversationTitle, /旧版连接/);
});

test('Codex caller identity follows the invoking thread, never the last selected chat', () => {
  assert.equal(codexCaller({ 'codex/thread-id': chatA }, undefined, {}), chatA);
  assert.equal(codexCaller({}, chatB, {}), chatB);
  assert.equal(codexCaller({}, undefined, { CODEX_THREAD_ID: chatB }), chatB);
  assert.throws(() => codexCaller({ threadId: chatA }, chatB, {}), { errorCode: 'CONVERSATION_MISMATCH' });
  assert.throws(() => codexCaller({}, undefined, {}), { errorCode: 'CONVERSATION_REQUIRED' });
});

test('two Codex chats sharing a workspace keep separate permissions, jobs, contexts and histories', async t => {
  const { hub, work } = createHub(t);
  const select = (conversationId, conversationTitle) => hub.registerWindow({
    host: 'codex', windowId: 'codex', conversationId, conversationTitle, workspacePath: work,
  });
  select(chatA, '论文');
  assert.equal(hub.store._enrichJobConversation({ cwd: work }).conversationId, null);
  hub.updateConversationState(chatA, { enabled: true, model: 'stepfun/step-5', reasoningEffort: 'max', sandbox: 'read-only' });
  await hub.setCapsuleVisibility({ conversationId: chatA, scope: 'conversation', visible: false });
  hub.store.createJob({ jobId: 'job-a', prompt: 'A', conversationId: chatA, cwd: work });
  select(chatB, '代码');
  hub.updateConversationState(chatB, { enabled: false, reasoningEffort: 'high', sandbox: 'full-access' });
  const b = hub.getCapsuleSnapshot({ conversationId: chatB });
  assert.equal(b.activeJobs.length, 0);
  assert.equal(b.stepcodeAccess.enabled, false);
  assert.ok(!b.conversationStates[chatB].capsuleHidden);
  assert.equal(b.effectiveDefaults.reasoningEffort, 'high');
  assert.equal(hub.getCapsuleSnapshot({ conversationId: chatA }).activeJobs[0].jobId, 'job-a');
  hub.store.finishJob('job-a', { status: 'completed', responseText: 'A' });
  hub.store.createJob({ jobId: 'job-b', prompt: 'B', conversationId: chatB, cwd: work });
  hub.store.finishJob('job-b', { status: 'completed', responseText: 'B' });
  select(chatA, '论文改名');
  const a = hub.getCapsuleSnapshot({ conversationId: chatA });
  assert.equal(a.stepcodeAccess.enabled, true);
  assert.equal(a.effectiveDefaults.sandbox, 'read-only');
  assert.equal(a.effectiveDefaults.reasoningEffort, 'max');
  assert.equal(a.conversationStates[chatA].capsuleHidden, true);
  assert.deepEqual(hub.getHistory({ conversationId: chatA }).items.map(j => j.jobId), ['job-a']);
  assert.deepEqual(hub.getHistory({ conversationId: chatB }).items.map(j => j.jobId), ['job-b']);
  const all = hub.getHistory({ conversationId: chatA, historyScope: 'all' });
  assert.deepEqual(all.groups.map(g => g.conversationTitle), ['论文改名', '代码']);
  hub.store.clearHistory({ conversationId: chatB });
  assert.equal(hub.getHistory({ conversationId: chatA }).totalCount, 1);
  assert.equal(hub.getHistory({ conversationId: chatB }).totalCount, 0);
});
