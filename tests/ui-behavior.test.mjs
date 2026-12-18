import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { capsuleWindow } from './helpers/capsule-dom.mjs';
import { CODEX_SESSION, codexCaller, codexProject, codexTarget, nativeTitle } from '../codex/threads.mjs';
import { NativeDesktop } from '../codex/native.mjs';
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

const chatA = '11111111-1000-4000-8000-000000000001';
const chatB = '11111111-1000-4000-8000-000000000002';
const selection = { model: 'stepfun/step-5', reasoningEffort: 'max', forceModel: true };

test('Codex uses caller ID even for duplicate titles, explicit project beats host cwd, no cwd guessing', t => {
  const { home, work } = createHub(t);
  const path = join(home, 'session_index.jsonl');
  writeFileSync(path, [chatA, chatB].map(id => JSON.stringify({ id, thread_name: '同名' })).join('\n') + '\n{');
  for (const id of [chatA, chatB]) assert.equal(codexProject(id, home).title, '同名');
  assert.throws(() => codexTarget({}, {}), { errorCode: 'WORKSPACE_REQUIRED' });
  assert.throws(() => codexTarget({ threadId: 'x', sessionKey: 'y' }, {}), { errorCode: 'CODEX_BRANCH_DISABLED' });
  const a = codexTarget({ cwd: work }, { title: '测试', cwd: home });
  const b = codexTarget({}, { title: '改名', cwd: work });
  assert.equal(a.sessionKey, b.sessionKey);
  assert.equal(a.sessionKey, codexTarget({}, { cwd: home }).sessionKey);
  assert.throws(() => codexTarget({ cwd: work, sessionKey: 'other' }, {}), { errorCode: 'CODEX_BRANCH_DISABLED' });
  assert.equal(codexTarget({ threadId: 'x' }, {}).sessionKey, CODEX_SESSION);
  assert.notEqual(nativeTitle('同名', chatA), nativeTitle('同名', chatB));
});

test('Codex keeps one native thread per chat across directories, model changes and renames', async t => {
  const { hub, work, home } = createHub(t, { portable: true });
  const shown = [];
  hub.runner.desktop = new NativeDesktop(() => true, async target => { shown.push(target); return 'selected'; });
  const target = (conversationId, cwd, title, extra = {}) => ({ conversationId, ...extra,
    ...codexTarget({ cwd, ...extra }, { title }) });
  const run = params => hub.startAndWaitJob({ ...selection, ...params, prompt: 'step', mode: 'ask', waitSec: 8 });
  const a = target(chatA, work, '同名'), b = target(chatB, work, '同名');
  const a1 = await run(a), b1 = await run(b);
  assert.equal(a1.status, 'completed', a1.error);
  assert.notEqual(a1.threadId, b1.threadId);
  const a2 = await run(target(chatA, work, '改名'));
  assert.equal(a2.threadId, a1.threadId);
  assert.match(a2.nativeNotice, /已续接同一线程/);
  assert.equal(a1.nativeNotice, undefined);
  assert.equal(shown[2].title, nativeTitle('改名', a1.threadId));
  assert.equal(shown.length, 3);
  const other = await run(target(chatA, home, '改名', { model: 'small', reasoningEffort: 'off' }));
  assert.equal(other.status, 'completed', other.error);
  assert.equal(a1.threadId, other.threadId);
  assert.equal(other.cwd, home);
  assert.equal(other.reasoningEffort, 'off');
  assert.equal(shown[3].cwd, work, 'desktop still locates the original session file');
  await assert.rejects(hub.manageThread({ ...a, action: 'fork', threadId: a1.threadId }), { errorCode: 'CODEX_BRANCH_DISABLED' });
  // A v3.3.0 MCP connection sends only the chat ID for these operations.
  assert.match(hub.capability({ conversationId: chatA }).selectionPolicy, /询问用户/);
  await assert.rejects(hub.manageThread({ conversationId: chatA, action: 'fork', threadId: a1.threadId }), { errorCode: 'CODEX_BRANCH_DISABLED' });
  assert.equal((await hub.manageThread({ conversationId: chatA, action: 'preview' })).threadId, a1.threadId);
  assert.equal((await hub.manageThread({ ...a, action: 'preview' })).totalMessages, 6);
  assert.equal((await hub.manageThread({ ...b, action: 'preview' })).totalMessages, 2);
  assert.equal(shown.length, 4);
  assert.equal((await hub.manageThread({ ...a, cwd: home, action: 'open' })).threadId, a1.threadId);
  assert.equal(shown.length, 5);
  await assert.rejects(run(target(chatB, work, '错误对话', { threadId: a1.threadId })), { errorCode: 'THREAD_NOT_OWNED' });
  await hub.manageThread({ ...a, action: 'close' });
  assert.equal((await hub.manageThread({ ...a, action: 'open' })).status, 'no-thread');
  assert.notEqual((await run(a)).threadId, a1.threadId);
});

test('Codex adopts existing sessions once and asks before choosing among old branches', async t => {
  const { hub, work, home } = createHub(t, { portable: true });
  hub.runner.desktop = new NativeDesktop(() => false);
  const run = extra => hub.startAndWaitJob({ conversationId: chatA, cwd: work, ...selection,
    prompt: 'step', mode: 'ask', waitSec: 6, ...extra });
  const legacy = await run({ sessionKey: 'codex-project:old' });
  const current = { ...codexTarget({ cwd: home }, { title: '升级' }) };
  assert.equal((await run(current)).threadId, legacy.threadId);
  assert.equal(hub.store.getThreads()[legacy.threadId].sessionKey, CODEX_SESSION);
  const branch = await run({ sessionKey: 'previous-branch' });
  await assert.rejects(run({ ...current, threadId: branch.threadId }), { errorCode: 'CODEX_THREAD_BOUND' });
  hub.store.saveThreadMeta(legacy.threadId, { sessionKey: 'codex-project:old' });
  await assert.rejects(run(current), { errorCode: 'AMBIGUOUS_THREAD' });
  assert.equal((await run({ ...current, threadId: legacy.threadId })).threadId, legacy.threadId);
  assert.equal((await run(current)).threadId, legacy.threadId);
  assert.equal(Object.keys(hub.store.getThreads()).length, 2);
});

test('Concurrent first Codex calls cannot split the mapping or focus an older thread late', async t => {
  const { hub, work, home } = createHub(t, { portable: true });
  const shown = [];
  hub.runner.desktop = new NativeDesktop(() => true, async item => { shown.push(item.title); return 'selected'; });
  const a = { conversationId: chatA, ...selection, ...codexTarget({ cwd: work }, { title: 'A' }) };
  const first = await hub.startAndWaitJob({ ...a, prompt: '[hold]', waitSec: 0 });
  await assert.rejects(hub.startAndWaitJob({ ...a, cwd: home, prompt: 'second', waitSec: 0 }), /操作正在执行/);
  await until(() => hub.runner.jobs.get(first.jobId)?.accepted, 'first request started');
  assert.equal(shown.length, 0, 'do not cache an incomplete first reply');
  assert.equal((await hub.manageThread({ ...a, action: 'open' })).status, 'busy');
  await hub.waitJob(first.jobId, { conversationId: chatA, cancel: true, waitSec: 5 });
  assert.equal(shown.length, 0);
  assert.equal((await hub.manageThread({ ...a, action: 'list' })).threads.length, 1);
  const stale = hub.runner.desktop.reserve('old'), recent = hub.runner.desktop.reserve('new');
  assert.equal(await recent({ title: 'new' }), 'selected');
  assert.equal(await stale({ title: 'old' }), 'superseded');
  assert.equal(shown.at(-1), 'new');
});

test('Native UI failure leaves a completed task intact, denied calls never open StepCode', async t => {
  const { hub, work } = createHub(t, { portable: true });
  let opens = 0;
  hub.runner.desktop = new NativeDesktop(() => true, async () => { opens++; throw new Error('app missing'); });
  const a = { conversationId: chatA, ...selection, ...codexTarget({ cwd: work }, {}), prompt: 'read', waitSec: 6 };
  await assert.rejects(hub.startAndWaitJob({ ...a, model: 'small' }), { errorCode: 'CODEX_SELECTION_MISMATCH' });
  await assert.rejects(hub.startAndWaitJob({ ...a, model: '' }), { errorCode: 'CODEX_SELECTION_REQUIRED' });
  assert.equal(opens, 0);
  const first = await hub.startAndWaitJob(a);
  assert.equal(first.status, 'completed');
  assert.equal(first.nativeDesktop, 'unavailable');
  hub.setConversationAccess({ conversationId: chatA, enabled: false });
  await assert.rejects(hub.startAndWaitJob(a), { errorCode: 'STEPCODE_DISABLED' });
  await assert.rejects(hub.manageThread({ ...a, action: 'open' }), { errorCode: 'STEPCODE_DISABLED' });
  assert.equal(opens, 1);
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
