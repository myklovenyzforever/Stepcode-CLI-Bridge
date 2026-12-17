/** Optional native UI. MCP startup never installs dependencies or waits for a GUI. */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ensureDirSync, isProcessAlive, PLUGIN_ROOT, readJsonSafeSync, resolveBridgeDataDir, writeJsonAtomicSync } from '../lib/paths.mjs';

const version = '45.8.1';
// SHA-256 of the official release archives, from electron@45.8.1/checksums.json.
const hashes = {
  'win32-x64': '79952d052efe63056a11e868b1261585222a2bad42591d92ee90e7c0e10d1178',
  'win32-arm64': '88142a20c6212ad9cadaa18210c803b2913c8621b246f4555fcd410ce7a73bdd',
  'darwin-x64': '437f2d5572d70ba33109620f246045075849a2042bc2f3c487cf04adb1f5752f',
  'darwin-arm64': '953b6663354bfe9cc51a2a75eb272d1f661a5c508bb0dab0f00cc94325d595ac',
  'linux-x64': 'd481723fa62485b11f9fb475f8d22b4d5646f39a500d4b4767f105c98140ed97',
  'linux-arm64': '45abbcde253e7f48aa174580900b5337a596ad066cb337c2184dad05e16a87e2',
};
const platform = process.platform + '-' + process.arch;
export const data = resolveBridgeDataDir();
export const files = Object.fromEntries(['desktop', 'session', 'current', 'position'].map(key =>
  [key, join(data, 'ui-' + key + '.json')]));
const runtime = join(data, 'runtime', 'electron-' + version + '-' + platform);
const binary = process.platform === 'win32' ? 'electron.exe' :
  process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron';
const executable = join(runtime, binary);

function run(command, args) {
  const result = spawnSync(command, args, { windowsHide: true, stdio: 'inherit' });
  if (result.status !== 0) throw result.error || new Error(command + ' 执行失败。');
}

async function installRuntime() {
  if (existsSync(executable)) return;
  if (!hashes[platform]) throw new Error('暂不支持桌面运行时 ' + platform);
  ensureDirSync(join(data, 'runtime'));
  const temp = mkdtempSync(join(data, 'runtime', 'install-'));
  const archive = process.env.STEPCODE_ELECTRON_ARCHIVE ? resolve(process.env.STEPCODE_ELECTRON_ARCHIVE) : join(temp, 'electron.zip');
  const dist = join(temp, 'dist');
  try {
    if (!process.env.STEPCODE_ELECTRON_ARCHIVE) {
      console.log('[desktop] 正在下载 Electron ' + version + ' 运行时…');
      run(process.platform === 'win32' ? 'curl.exe' : 'curl', ['--fail', '--location', '--proto', '=https',
        '--retry', '2', '--max-time', '600', '-o', archive,
        'https://github.com/electron/electron/releases/download/v' + version + '/electron-v' + version + '-' + platform + '.zip']);
    }
    const sha = createHash('sha256');
    for await (const chunk of createReadStream(archive)) sha.update(chunk);
    if (sha.digest('hex') !== hashes[platform]) throw new Error('Electron 安装包校验失败。');
    ensureDirSync(dist);
    if (process.platform === 'win32') run('tar.exe', ['-xf', archive, '-C', dist]);
    else if (process.platform === 'darwin') run('ditto', ['-x', '-k', archive, dist]);
    else run('unzip', ['-q', archive, '-d', dist]);
    if (!existsSync(join(dist, binary))) throw new Error('安装包缺少桌面运行时。');
    renameSync(dist, runtime);
  } finally { rmSync(temp, { recursive: true, force: true, maxRetries: 3 }); }
}

export function desktopStatus() {
  const session = readJsonSafeSync(files.session);
  return { enabled: readJsonSafeSync(files.desktop)?.enabled === true,
    running: Boolean(session && isProcessAlive(session.pid)), installed: existsSync(executable) };
}

export function focusConversation(conversationId, client, cwd) {
  writeJsonAtomicSync(files.current, { conversationId, client: String(client || 'MCP').slice(0, 48), cwd, at: Date.now() });
}

export function launchDesktop(action = 'auto') {
  const status = desktopStatus();
  if (!status.enabled || !status.installed || (action === 'auto' && status.running)) return;
  const env = { ...process.env, STEPCODE_BRIDGE_NODE: process.execPath, STEPCODE_BRIDGE_DATA_DIR: data };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(executable, [join(PLUGIN_ROOT, 'desktop', 'main.mjs'), '--bridge-action=' + action], {
    env, cwd: PLUGIN_ROOT, detached: true, stdio: 'ignore', windowsHide: false,
  });
  child.on('error', err => console.error('[desktop] ' + err.message));
  child.unref();
}

export async function manageDesktop(action = 'status', conversationId) {
  if (action === 'status') {
    const status = desktopStatus();
    const session = status.running && readJsonSafeSync(files.session);
    return console.log(JSON.stringify({ ...status, visible: !!session?.visible, drawn: session?.drawn }));
  }
  if (!['on', 'off', 'panel', 'show'].includes(action)) throw new Error('desktop on|off|panel|show|status');
  const enabled = action !== 'off';
  if (enabled) {
    await installRuntime();
    const codexConfig = join(data, 'codex-ui.json');
    if (readJsonSafeSync(codexConfig)?.enabled) writeJsonAtomicSync(codexConfig, { enabled: false });
  }
  writeJsonAtomicSync(files.desktop, { enabled });
  if (enabled && conversationId) focusConversation(conversationId, 'Codex', process.cwd());
  if (enabled) launchDesktop(action);
  for (let i = 0; i < 80 && desktopStatus().running !== enabled; i++) await delay(200);
  if (desktopStatus().running !== enabled) throw new Error('桌面程序未响应，请检查 ui-error.log。');
  console.log(JSON.stringify(desktopStatus()));
}
