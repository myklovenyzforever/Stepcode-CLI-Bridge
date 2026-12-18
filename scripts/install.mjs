#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { HubClient } from '../mcp/hub-client.mjs';
import { BRIDGE_INFO, PLUGIN_ROOT, normalizeWindowsPath, resolveBridgeDataDir, resolveGeminiBaseDir, writeJsonAtomicSync } from '../lib/paths.mjs';
import { resolveStepCodeLaunchSpec } from '../lib/stepcode-client.mjs';

const action = process.argv[2] || 'install';
const host = process.argv[3] || 'mcp';
const agy = host === 'agy';
const marketplaceName = 'stepcode-local';
const marketplace = join(PLUGIN_ROOT, '.stepcode-local', 'marketplace');
const pluginName = agy ? 'agy-stepcode-bridge' : BRIDGE_INFO.name;
const plugins = agy ? resolve(resolveGeminiBaseDir(), 'config', 'plugins')
  : host === 'codex' ? join(marketplace, 'plugins') : join(resolveBridgeDataDir(), 'plugins');
const target = join(plugins, pluginName);
const required = [
  'codex/threads.mjs', 'codex/native.mjs', 'codex/stepcode.ps1',
  'desktop/launcher.mjs', 'desktop/main.mjs', 'desktop/preload.cjs', 'desktop/client.js', 'desktop/host.ps1', 'desktop/window.mjs',
  'mcp.json', 'LICENSE', 'CHANGELOG.md', 'README.md', 'package.json', 'plugin.json', 'mcp_config.json', 'assets/logo.svg',
  'bridge-daemon.mjs', 'lib/paths.mjs', 'lib/store.mjs', 'lib/stepcode-client.mjs', 'lib/stepcode-config.mjs',
  'lib/stepcode-quota.mjs', 'lib/job-runner.mjs', 'lib/hub-service.mjs', 'lib/http-bridge.mjs', 'lib/file-tools.mjs',
  'lib/cdp-injector.mjs', 'lib/cdp-socket.mjs', 'mcp/hub-client.mjs', 'mcp/server.mjs', 'sidecars/panel/sidecar.json',
  'sidecars/panel/main.mjs', 'sidecars/panel/routes.mjs',
  'sidecars/panel/overlay-client.js', 'sidecars/panel/web/index.html', 'sidecars/panel/web/app.js', 'sidecars/panel/web/styles.css',
  'sidecars/panel/web/modules/state-sync.js', 'sidecars/panel/web/modules/markdown-diff.js',
  'sidecars/panel/web/modules/job-inspector.js', 'sidecars/panel/web/modules/accounts-settings.js',
  'sidecars/panel/web/modules/history-threads.js',
  'rules/AGENTS.md', 'skills/stepcode-bridge/SKILL.md', 'scripts/install.mjs', 'tests/bridge.test.mjs', 'tests/mock-step.mjs',
  'tests/security-scope.test.mjs', 'tests/protocol-runner.test.mjs', 'tests/store-persistence.test.mjs',
  'tests/cdp-capsule.test.mjs', 'tests/ui-behavior.test.mjs', 'tests/helpers/fixtures.mjs', 'tests/helpers/panel.mjs',
  'tests/helpers/capsule-dom.mjs', 'tests/helpers/debugger.mjs', 'tests/helpers/browser.mjs', 'tests/helpers/browser-checks.js',
];

function doctor(dir) {
  if (Number(process.versions.node.split('.')[0]) < 20) throw new Error('需要 Node.js 20 或更高版本。');
  console.log(`[doctor] Node.js ${process.versions.node}`);
  for (const file of required) if (!existsSync(join(dir, file))) throw new Error(`缺少 ${file}`);
  for (const file of required.filter((name) => name.endsWith('.json'))) JSON.parse(readFileSync(join(dir, file), 'utf8'));
  let count = 0;
  for (const name of required.filter((p) => /\.[cm]?js$/.test(p))) {
    const file = join(dir, name);
    const result = spawnSync(process.execPath, ['--check', file], { windowsHide: true, stdio: 'ignore' });
    if (result.status !== 0) throw new Error(`语法检查失败 ${relative(dir, file)}`);
    count++;
  }
  const spec = resolveStepCodeLaunchSpec();
  console.log(`[doctor] ${required.length} 个必需文件齐备，${count} 个 JS 文件通过语法检查`);
  console.log(`[doctor] StepCode ${spec.command === process.execPath ? '脚本' : '可执行文件'}已找到`);
}

function assertOwnedTarget() {
  if (!existsSync(target)) return;
  if (relative(realpathSync(plugins), realpathSync(target)) !== pluginName) throw new Error('安装目标指向其他目录。');
  const manifest = join(target, 'plugin.json');
  if (readdirSync(target).length && (!existsSync(manifest) || JSON.parse(readFileSync(manifest, 'utf8')).name !== pluginName)) {
    throw new Error('安装目录已由其他项目使用。');
  }
}

function targetFile(relativePath) {
  const dest = join(target, relativePath);
  let current = target;
  for (const part of relative(target, dest).split(sep)) {
    current = join(current, part);
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('安装目标包含符号链接。');
  }
  return dest;
}

function printConfig(dir) {
  const entry = { command: process.execPath, args: [join(dir, 'mcp', 'server.mjs')] };
  console.log(JSON.stringify({ mcpServers: { stepcode: entry } }, null, 2));
}

function codex(...args) {
  const result = spawnSync('codex', [...args, '--json'], {
    windowsHide: true, encoding: 'utf8', maxBuffer: 16 << 20,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || 'Codex CLI 操作失败。');
  return JSON.parse(result.stdout);
}

function checkMarketplace() {
  const entry = codex('plugin', 'marketplace', 'list').marketplaces.find(m => m.name === marketplaceName);
  if (entry && resolve(normalizeWindowsPath(entry.root)) !== marketplace) {
    throw new Error('Codex 中已有其他路径的 stepcode-local 插件源，请在原安装目录操作。');
  }
  if (!entry && action === 'install' && codex('mcp', 'list').some(server => server.name === 'stepcode')) {
    throw new Error('Codex 已有同名 stepcode MCP 服务，请先核对原服务。');
  }
  return entry;
}

function installCodex() {
  const catalog = join(marketplace, '.agents', 'plugins', 'marketplace.json');
  writeJsonAtomicSync(catalog, {
    name: marketplaceName, interface: { displayName: BRIDGE_INFO.title },
    plugins: [{
      name: pluginName, source: { source: 'local', path: './plugins/' + pluginName },
      policy: { installation: 'AVAILABLE', authentication: 'ON_USE' }, category: 'Developer Tools',
    }],
  });
  codex('plugin', 'marketplace', 'add', marketplace);
  const id = pluginName + '@' + marketplaceName;
  // Marketplace refresh can install the release before "plugin add". On Windows,
  // replacing that now-active cache entry can fail with a sharing violation.
  function installed() {
    const plugin = codex('plugin', 'list', '--marketplace', marketplaceName).installed.find(p => p.pluginId === id);
    if (!plugin?.enabled || plugin.version !== BRIDGE_INFO.version) return false;
    const server = codex('mcp', 'get', 'stepcode');
    const script = normalizeWindowsPath(server.transport?.args?.[0]);
    if (!server.enabled || !script.endsWith(join(pluginName, BRIDGE_INFO.version, 'mcp', 'server.mjs'))) return false;
    const root = dirname(dirname(script));
    return required.every(file => existsSync(join(root, file)) &&
      readFileSync(join(root, file)).equals(readFileSync(targetFile(file))));
  }
  if (!installed()) {
    try { codex('plugin', 'add', id); }
    catch (err) { if (!installed()) throw err; }
    if (!installed()) throw new Error('Codex 启用的插件与本地发行文件不一致，请检查插件状态。');
  }
  const oldUi = join(resolveBridgeDataDir(), 'codex-ui.json');
  if (existsSync(oldUi)) writeJsonAtomicSync(oldUi, { enabled: false });
  console.log('[install] Codex 已连接 ' + id + ' v' + BRIDGE_INFO.version + '。');
}

function copyRelease() {
  assertOwnedTarget();
  if (existsSync(target) && realpathSync(PLUGIN_ROOT) === realpathSync(target)) return;
  mkdirSync(target, { recursive: true });
  // Remove retired files only from this plugin's generated installation directory.
  for (const file of ['Capsule.cs', 'host.ps1', 'adapter.mjs', 'session.mjs', 'panel.mjs', 'panel.js']) {
    const retired = targetFile('codex/' + file);
    if (existsSync(retired)) unlinkSync(retired);
  }
  for (const file of required) {
    const dest = targetFile(file);
    mkdirSync(dirname(dest), { recursive: true });
    if (agy && file === 'plugin.json') {
      // Preserve the original host ID so existing sidecar links and user data keep working.
      const { version, license, repository, description } = JSON.parse(readFileSync(join(PLUGIN_ROOT, file), 'utf8'));
      writeJsonAtomicSync(dest, { name: pluginName, displayName: BRIDGE_INFO.title, version, license,
        repository, description, logo: 'assets/logo.svg', suggestedPrompts: ['用 StepCode 只读审查当前项目', '查看 StepCode 任务进度'] });
    } else copyFileSync(join(PLUGIN_ROOT, file), dest);
  }
  doctor(target);
}

function uninstall() {
  assertOwnedTarget();
  if (host === 'codex' && checkMarketplace()) {
    const id = pluginName + '@' + marketplaceName;
    if (codex('plugin', 'list', '--marketplace', marketplaceName).installed.some(p => p.pluginId === id)) {
      codex('plugin', 'remove', id);
    }
    codex('plugin', 'marketplace', 'remove', marketplaceName);
  }
  if (existsSync(target)) {
    const files = required.map(targetFile);
    for (const file of files) if (existsSync(file)) unlinkSync(file);
    const dirs = new Set([target]);
    for (const file of files) {
      for (let dir = dirname(file); dir !== target; dir = dirname(dir)) dirs.add(dir);
    }
    for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
      if (existsSync(dir) && !readdirSync(dir).length) rmdirSync(dir);
    }
  }
  console.log('[uninstall] 已移除插件发行文件，StepCode 配置和对话数据保留。');
}

async function access(conversationId, level) {
  if (!conversationId || conversationId === '__unassigned__' || !['off', 'read-only', 'full-access'].includes(level)) {
    throw new Error('用法：node scripts/install.mjs access <conversationId> off|read-only|full-access');
  }
  const client = new HubClient({ role: 'access' });
  try {
    const conversationState = level === 'off' ? { enabled: false, sandbox: 'read-only' } : { enabled: true, sandbox: level };
    const result = await client.callApi('/api/settings', { method: 'POST', body: { conversationId, conversationState } });
    console.log(JSON.stringify({ conversationId, enabled: result.stepcodeAccess.enabled, sandbox: result.effectiveDefaults.sandbox }));
  } finally { client.unregisterClient(); }
}

try {
  if (action === 'doctor') doctor(PLUGIN_ROOT);
  else if (action === 'native') {
    const { configureNative } = await import('../codex/native.mjs');
    console.log(JSON.stringify(configureNative(resolveBridgeDataDir(), process.argv[3] || 'status')));
  }
  else if (action === 'codex-ui') {
    if (process.argv[3] === 'off') writeJsonAtomicSync(join(resolveBridgeDataDir(), 'codex-ui.json'), { enabled: false });
    else if (process.argv[3] && process.argv[3] !== 'status') throw new Error('Codex 胶囊与侧栏已移除。请使用 native on。');
    console.log(JSON.stringify({ enabled: false, running: false, replacement: 'native' }));
  }
  else if (action === 'desktop') {
    const { manageDesktop } = await import('../desktop/launcher.mjs');
    await manageDesktop(process.argv[3], process.argv[4]);
  }
  else if (action === 'config') printConfig(PLUGIN_ROOT);
  else if (action === 'access') await access(process.argv[3]?.trim(), process.argv[4]);
  else if (['mcp', 'codex', 'agy'].includes(host) && action === 'install') {
    doctor(PLUGIN_ROOT);
    if (host === 'codex') checkMarketplace();
    copyRelease();
    if (host === 'codex') installCodex();
    else if (agy) console.log('[install] 请在 Antigravity 中重新加载插件。');
    else printConfig(target);
  } else if (['mcp', 'codex', 'agy'].includes(host) && action === 'uninstall') uninstall();
  else throw new Error('用法：node scripts/install.mjs install|uninstall [mcp|codex|agy] 或 doctor|config|access|desktop|native');
} catch (err) {
  console.error(`[${action}] ${err.message}`);
  process.exitCode = 1;
}
