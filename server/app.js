import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { WebSocketServer } from 'ws';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.glb': 'model/gltf-binary', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.webp': 'image/webp' };
const SETTINGS = new Set(['connect', 'disconnect', 'findLocal', 'findAntigravity', 'signIn', 'welcomed']);

/**
 * Serves the page and the live connection. This connection can start agents
 * that edit files, so only pages from this same local address may use it:
 * without the Host and Origin checks any website you visit could connect.
 * The key is only in the link shown at start-up, so that other programs,
 * including commands an agent runs, can't quietly approve things or raise caps.
 */
export function createApp({ office, settings, dist, key, info = {} }) {
  const rightKey = (given) => {
    const [a, b] = [Buffer.from(String(given)), Buffer.from(key)];
    return a.length === b.length && timingSafeEqual(a, b);
  };
  const clients = new Set();
  const run = async (cmd) => {
    if (!SETTINGS.has(cmd?.type)) return office().command(cmd);
    if (!settings) throw new Error('This office is simulated, so there is nothing to connect.');
    try { return await settings.command(cmd); } finally { stateChanged(); }
  };
  let address;
  const localHosts = () => new Set([`127.0.0.1:${address.port}`, `localhost:${address.port}`]);

  const http = createServer(async (req, res) => {
    if (!localHosts().has(req.headers.host)) { res.writeHead(403).end('Forbidden'); return; }
    let path;
    try { path = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
    const file = normalize(join(dist, path === '/' ? 'index.html' : path));
    if (!file.startsWith(dist + sep)) { res.writeHead(404).end('Not found'); return; }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' }).end(body);
    } catch { res.writeHead(404).end('Not found'); }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, handleProtocols: () => 'office' });
  http.on('upgrade', (req, socket, head) => {
    const hosts = localHosts();
    const allowed = req.url === '/ws' && hosts.has(req.headers.host) && [...hosts].some((h) => req.headers.origin === `http://${h}`);
    const given = String(req.headers['sec-websocket-protocol'] ?? '').split(',').map((p) => p.trim()).find((p) => p.startsWith('key-'))?.slice(4);
    if (!allowed) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (!rightKey(given)) { ws.close(4001, 'Wrong key'); return; }
      clients.add(ws);
      ws.on('close', () => clients.delete(ws));
      ws.on('error', () => ws.close());
      ws.send(JSON.stringify({ type: 'state', state: office().snapshot(), info }));
      ws.on('message', async (data) => {
        let cmd;
        try { cmd = JSON.parse(data); } catch { return; }
        let reply;
        try { reply = { type: 'reply', ref: cmd?.ref, value: await run(cmd) }; } catch (error) {
          reply = { type: 'reply', ref: cmd?.ref, error: error.message };
        }
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(reply));
      });
    });
  });

  const broadcast = (message) => {
    const text = JSON.stringify(message);
    for (const ws of clients) if (ws.readyState === ws.OPEN) ws.send(text);
  };
  let timer = null;
  function stateChanged() {
    timer ??= setTimeout(() => { timer = null; broadcast({ type: 'state', state: office().snapshot(), info }); }, 80);
  }
  return {
    stateChanged,
    toast: (text) => broadcast({ type: 'toast', text }),
    listen: (port) => new Promise((resolve, reject) => {
      http.once('error', reject);
      http.listen(port, '127.0.0.1', () => { address = http.address(); resolve(address.port); });
    }),
    close() { clearTimeout(timer); for (const ws of clients) ws.terminate(); http.close(); },
  };
}
