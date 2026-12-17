/** Keep an already-open Windows Codex window usable while its pre-upgrade MCP clients are still loaded. */
import { HubClient } from '../mcp/hub-client.mjs';
import { isProcessAlive } from '../lib/paths.mjs';
import { attachCodex, codexEnabled, codexStatus, ownsCodexWindow } from './adapter.mjs';

const parent = Number(process.argv[2]);
if (!Number.isSafeInteger(parent) || parent <= 0 || !isProcessAlive(parent) || !codexEnabled()) process.exit(0);
const client = new HubClient({ role: 'codex-window' });
const detach = attachCodex(client, 'codex-window', 'window');
const timer = setInterval(() => {
  const status = codexStatus();
  if (!status.enabled || !isProcessAlive(parent) || (status.running && !ownsCodexWindow())) {
    clearInterval(timer);
    detach();
    client.unregisterClient();
  }
}, 1000);
process.once('exit', () => { detach(); client.unregisterClient(); });
