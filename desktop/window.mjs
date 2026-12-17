import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { PLUGIN_ROOT } from '../lib/paths.mjs';
import { registerPanelRoutes } from '../sidecars/panel/routes.mjs';

const clamp = (value, min, max) => Math.max(min, Math.min(max, Math.round(value)));
export function placement(rect, work, size, offset, bottom) {
  const x = rect.x + (rect.width - size.width) / 2 + (offset?.x || 0);
  const y = (bottom ? rect.y + rect.height - size.height - 14 : rect.y + 6) + (offset?.y || 0);
  return {
    x: clamp(x, work.x, work.x + work.width - size.width),
    y: clamp(y, work.y, work.y + work.height - size.height), ...size,
  };
}

export function rememberScope(recent, item, pinned) {
  if (!item?.conversationId || typeof item.conversationId !== 'string') return recent;
  const next = [item, ...recent.filter(entry => entry.conversationId !== item.conversationId)];
  const fixed = next.find(entry => entry.conversationId === pinned);
  const visible = next.slice(0, 30);
  if (fixed && !visible.includes(fixed)) visible[29] = fixed;
  return visible;
}

const html = 'text/html; charset=utf-8';
const js = 'application/javascript; charset=utf-8';
const limits = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
class LocalResponse extends Response {
  constructor(body, { contentType, status = 200 }) {
    super(body, { status, headers: { 'Content-Type': contentType, 'Content-Security-Policy': limits,
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  }
}

// Only the app's isolated Electron session serves this origin. No additional listening socket.
// The bearer token stays in HubClient in the main process. Reuse the Sidecar's exact route allowlist.
export function desktopProtocol(hubClient, { codex = false } = {}) {
  const pages = new Map(), routes = new Map();
  registerPanelRoutes({
    page: (path, handler) => pages.set(path, handler),
    api: (path, handler, method) => routes.set(method + ' ' + path, handler),
  }, LocalResponse, hubClient);
  const raw = file => readFileSync(join(PLUGIN_ROOT, file), 'utf8');
  pages.set('/capsule', () => new LocalResponse(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <title>StepCode 悬浮胶囊</title><style>body{margin:0;display:flex;align-items:center;height:100vh;justify-content:center}</style>
    </head><body><script src="/desktop.js"></script><script src="/capsule.js"></script></body></html>`, { contentType: html }));
  pages.set('/', () => new LocalResponse(raw('sidecars/panel/web/index.html')
    .replace('<!--AGY_BRIDGE_BOOT-->', '<script src="/desktop.js" defer></script>')
    .replace('<script src="/app.js"></script>', codex ? '' : '<script defer src="/app.js"></script>'), { contentType: html }));
  pages.set('/desktop.js', () => new LocalResponse(raw('desktop/client.js'), { contentType: js }));
  pages.set('/capsule.js', () => new LocalResponse(raw('sidecars/panel/overlay-client.js'), { contentType: js }));
  if (codex) {
    pages.delete('/capsule');
    pages.delete('/capsule.js');
    pages.set('/desktop.js', () => new LocalResponse(raw('codex/panel.js'), { contentType: js }));
  }
  return async request => {
    const url = new URL(request.url);
    if (url.protocol !== 'stepbridge:' || url.host !== 'app') return new Response(null, { status: 403 });
    if (request.method === 'GET' && pages.has(url.pathname)) return pages.get(url.pathname)();
    const handler = routes.get(request.method + ' ' + url.pathname);
    if (!handler) return new Response(null, { status: 404 });
    const params = request.method === 'POST' ? await request.json() : Object.fromEntries(url.searchParams);
    const result = await handler(params);
    return result instanceof Response ? result : new LocalResponse(JSON.stringify(result), { contentType: 'application/json' });
  };
}
