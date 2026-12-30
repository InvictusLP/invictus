import { readFile, stat } from 'node:fs/promises';
import { createServer, ServerResponse, request as send } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream';
import { brotliCompressSync, constants } from 'node:zlib';
import { compressible, encodingFor } from './encoding.mjs';
import { shellFileOf } from './shells.mjs';

// Reproduce the earlier browser benchmark without changing the release export.
const compare = process.argv.includes('--brotli4');
const compressed = new Map();

const root = resolve('out');
// Served as the edge must serve it: one shell per dynamic route, each page with its own headers (scripts/shells.mjs).
const manifest = JSON.parse(await readFile(resolve(root, '_shells.json'), 'utf8'));
const pageOf = (file) => {
  const path = `/${file
    .slice(root.length + 1)
    .split(sep)
    .join('/')}`.replace(/(^|\/)index\.html$/, '$1');
  return manifest.pages[path] ?? manifest.pages['/404.html'] ?? {};
};
const types = {
  '.html': 'text/html; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};
const rust = process.argv.includes('--rust-api');
const server = createServer(async (request, response) => {
  try {
    if (rust && /^\/v1(?:[/?]|$)/.test(request.url)) return forward(request, response);
    const url = new URL(request.url ?? '/', 'http://localhost');
    const shell = shellFileOf(url.pathname);
    const candidates = shell ? [shell] : [url.pathname, decodeURIComponent(url.pathname)];
    let file;
    for (const pathname of candidates) {
      let path = resolve(root, `.${pathname}`);
      if (/\.(?:gz|br)$/i.test(path)) continue;
      if (path !== root && !path.startsWith(root + sep)) continue;
      try {
        if ((await stat(path)).isDirectory()) path = resolve(path, 'index.html');
        if ((await stat(path)).isFile()) {
          file = path;
          break;
        }
      } catch {
        /* Try the other encoding. */
      }
    }
    const status = file ? 200 : 404;
    file ??= resolve(root, '404.html');
    const vary = compressible(file);
    const encoding = vary ? encodingFor(request.headers['accept-encoding']) : 'identity';
    if (encoding === null) {
      response.writeHead(406, { vary: 'Accept-Encoding' }).end();
      return;
    }
    let payload;
    if (compare && encoding === 'br') {
      payload =
        compressed.get(file) ??
        brotliCompressSync(await readFile(file), { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } });
      if (compressed.size >= 256) compressed.clear();
      compressed.set(file, payload);
    } else {
      const suffix = encoding === 'br' ? '.br' : encoding === 'gzip' ? '.gz' : '';
      payload = await readFile(file + suffix);
    }
    response.writeHead(status, {
      ...(file.endsWith('.html') ? pageOf(file) : {}),
      ...(vary ? { vary: 'Accept-Encoding' } : {}),
      ...(encoding !== 'identity' ? { 'content-encoding': encoding } : {}),
      'content-type': types[extname(file)] ?? 'application/octet-stream',
      'cache-control':
        file.includes('/_next/static/') || file.includes('/_mock/')
          ? 'public, max-age=31536000, immutable'
          : 'public, max-age=0, must-revalidate',
      'x-content-type-options': 'nosniff',
    });
    response.end(payload);
  } catch {
    response.writeHead(400);
    response.end('Bad request');
  }
});

function endToEnd(headers) {
  const skip = new Set([
    'host',
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
    'forwarded',
    'x-forwarded-for',
    'x-forwarded-host',
    'x-forwarded-proto',
    ...(headers.connection ?? '')
      .toLowerCase()
      .split(',')
      .map((name) => name.trim()),
  ]);
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !skip.has(name)));
}

function forward(request, response, head) {
  const headers = endToEnd(request.headers);
  if (['origin', 'sec-fetch-site', 'content-type'].some((key) => request.headers[key] !== headers[key]))
    return response.writeHead(400).end();
  if (head) Object.assign(headers, { connection: 'Upgrade', upgrade: 'websocket' });
  const upstream = send({ hostname: 'api', port: 8080, path: request.url, method: request.method, headers });
  upstream.setTimeout(10000, () => upstream.destroy());
  upstream.on('error', () => {
    if (response.headersSent) return response.destroy();
    response.writeHead(502, { 'content-type': 'application/problem+json', 'cache-control': 'no-store' });
    response.end('{"type":"about:blank","title":"API unavailable","status":502,"code":"unavailable"}');
  });
  response.on('close', () => upstream.destroy());
  upstream.on('response', (reply) => {
    response.writeHead(reply.statusCode, endToEnd(reply.headers));
    pipeline(reply, response, () => upstream.destroy());
  });
  if (!head) return request.pipe(upstream);

  const socket = request.socket;
  upstream.on('upgrade', (reply, peer, extra) => {
    if (socket.destroyed) return peer.destroy();
    peer.setTimeout(0);
    response.writeHead(reply.statusCode, reply.headers);
    response.flushHeaders();
    response.detachSocket(socket);
    if (extra.length) socket.write(extra);
    if (head.length) peer.write(head);
    pipeline(socket, peer, socket, () => peer.destroy());
  });
  upstream.end();
}

if (rust) {
  server.maxConnections = 256;
  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => socket.destroy());
    if (
      request.url !== '/v1/live' ||
      request.method !== 'GET' ||
      request.headers.upgrade?.toLowerCase() !== 'websocket'
    )
      return socket.destroy();
    const response = new ServerResponse(request);
    response.assignSocket(socket);
    response.on('finish', () => socket.end());
    forward(request, response, head);
  });
}

server.listen(Number(process.env.PORT ?? 3000), '0.0.0.0', () =>
  console.log(`Static preview: http://localhost:${process.env.PORT ?? 3000}`),
);
