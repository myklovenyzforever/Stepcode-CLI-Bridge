/** One-shot navigation in the installed StepCode app. Never monitor Codex windows. */
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { PLUGIN_ROOT, readJsonSafeSync, writeJsonAtomicSync } from '../lib/paths.mjs';

export function nativeEnabled(dir, env = process.env) {
  return process.platform === 'win32' && env.STEPCODE_BRIDGE_OPEN_NATIVE !== '0' &&
    readJsonSafeSync(join(dir, 'codex-native.json'))?.enabled !== false;
}

export function configureNative(dir, action) {
  if (!['on','off','status'].includes(action)) throw new Error('native on|off|status');
  if (action !== 'status') writeJsonAtomicSync(join(dir, 'codex-native.json'), { enabled: action === 'on' });
  return { enabled: nativeEnabled(dir), trigger: 'on-demand', capsule: false, sidebar: false };
}

export function openStepCode({ cwd, title }, signal) {
  return new Promise(resolve => {
    const helper = join(PLUGIN_ROOT, 'codex', 'stepcode.ps1');
    const exe = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = execFile(exe, ['-NoLogo','-NoProfile','-NonInteractive','-STA','-File',helper],
      { windowsHide: true, signal, timeout: 20000, cwd: PLUGIN_ROOT, maxBuffer: 4096 }, (err, out) => {
        const status = out?.trim();
        resolve(signal?.aborted ? 'superseded' : !err && /^(selected|opened|not-installed|not-found|ambiguous|unavailable)$/.test(status)
          ? status : 'unavailable');
      });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ cwd, title }));
  });
}

// A slower earlier job must never select its thread after a newer request.
// Display failures do not change the result of the CLI turn or cause a retry.
export class NativeDesktop {
  constructor(enabled, open = openStepCode) {
    this.enabled = enabled;
    this.open = open;
    this.results = new Map();
  }

  reserve(jobId) {
    this.current?.abort();
    const controller = this.current = new AbortController();
    const remember = status => {
      if (jobId) {
        this.results.set(jobId, status);
        if (this.results.size > 100) this.results.delete(this.results.keys().next().value);
      }
      return status;
    };
    const signal = controller.signal;
    if (jobId) remember('pending');
    return async ({ cwd, title, unavailable }) => {
      try {
        if (signal.aborted) return remember('superseded');
        if (unavailable) return remember('unavailable');
        if (!this.enabled()) return remember('disabled');
        return remember(await this.open({ cwd, title }, signal));
      } catch { return remember(signal.aborted ? 'superseded' : 'unavailable'); }
    };
  }
}
