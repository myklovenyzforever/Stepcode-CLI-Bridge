/** Local Codex tab. The Hub bearer never enters the browser or a URL. */
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { desktopProtocol } from '../desktop/window.mjs';

const random = () => randomBytes(32).toString('hex');
const publicFiles = new Set(['/', '/desktop.js', '/styles.css', '/logo.svg', '/app.js']);

export async function startPanel(hub, scope) {
  const route = desktopProtocol(hub, { codex: true });
  const session = random();
  let ticket, expiry, origin, seen = 0;
  const server = createServer(async (req, res) => {
    const finish = (status, body = '') => { res.statusCode = status; res.end(body); };
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    try {
      if (!origin || 'http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin)
          || !/^\/(?![\\/])/.test(req.url) || !['GET', 'POST'].includes(req.method)) return finish(403);
      const url = new URL(req.url, origin);
      if (url.origin !== origin || (req.method === 'POST' && req.headers.origin !== origin)) return finish(403);
      const path = url.pathname;
      if (path === '/connect' && req.method === 'POST') {
        if (!ticket || Date.now() > expiry || req.headers['x-stepcode-ticket'] !== ticket) return finish(403);
        ticket = null;
        return finish(200, session);
      }
      if (req.method !== 'GET' || !publicFiles.has(path)) {
        if (req.headers['x-stepcode-panel'] !== session) return finish(403);
        if (path === '/context' && req.method === 'GET') {
          seen = Date.now();
          res.setHeader('Content-Type', 'application/json');
          return finish(200, JSON.stringify(scope.read()));
        }
        if (!path.startsWith('/api/') && !(req.method === 'POST' && ['/pin', '/style'].includes(path))) return finish(404);
      }
      let body;
      if (req.method === 'POST') {
        if (req.headers['content-type']?.split(';')[0] !== 'application/json') return finish(415);
        const chunks = [];
        let size = 0;
        for await (const part of req) {
          size += part.length;
          if (size > 2 * 1024 * 1024) return finish(413);
          chunks.push(part);
        }
        body = Buffer.concat(chunks);
        if (path === '/style') {
          const { uiStyle } = JSON.parse(body);
          if (!['agy', 'codex'].includes(uiStyle)) return finish(400);
          scope.style(uiStyle);
          return finish(204);
        }
        if (path === '/pin') return finish(scope.pin(JSON.parse(body).conversationId) ? 204 : 400);
      }
      const result = await route(new Request('stepbridge://app' + path + url.search, { method: req.method, body }));
      for (const [name, value] of result.headers) res.setHeader(name, value);
      finish(result.status, Buffer.from(await result.arrayBuffer()));
    } catch { if (!res.headersSent) finish(400); else res.destroy(); }
  });
  server.requestTimeout = 15000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = 'http://127.0.0.1:' + server.address().port;
  return {
    open() {
      ticket = random();
      expiry = Date.now() + 30000;
      return origin + '/#' + ticket;
    },
    get seen() { return seen; },
    close() { server.close(); server.closeAllConnections(); },
  };
}
