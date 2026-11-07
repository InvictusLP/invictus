import { createServer, request, type Server } from 'node:http';
import type { RequestOptions } from 'node:https';
import type { AddressInfo } from 'node:net';

/** A local plain-HTTP server that answers like a hostile third party: redirects, floods, slow and wrong bodies. */
export type HostileServer = {
  /** Stands in for `https.request`: every connection lands on the local server; `pinned` records the address asked for. */
  transport: (options: RequestOptions) => ReturnType<typeof request>;
  pinned: string[];
  close: () => Promise<void>;
};

const ok = (type: string, body: string | Buffer) => ({ type, body });

export const startHostileServer = async (): Promise<HostileServer> => {
  const server: Server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    const send = (status: number, headers: Record<string, string>, body = '') => {
      res.writeHead(status, headers);
      res.end(body);
    };
    if (path === '/json') {
      const { type, body } = ok('application/json; charset=utf-8', '{"ok":true}');
      send(200, { 'content-type': type, 'last-modified': 'Fri, 06 Nov 2026 19:33:11 GMT' }, body as string);
    } else if (path === '/html') send(200, { 'content-type': 'text/html' }, '<html>challenge</html>');
    else if (path === '/big') send(200, { 'content-type': 'application/json' }, 'x'.repeat(2_000));
    else if (path === '/chunked-big') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('x'.repeat(600));
      res.end('x'.repeat(600));
    } else if (path === '/slow') res.writeHead(200, { 'content-type': 'application/json' });
    else if (path === '/limited') send(429, { 'retry-after': '30' });
    else if (path === '/empty-retry') send(429, { 'retry-after': ' ' });
    else if (path === '/loop') send(302, { location: '/loop' });
    else if (path === '/to-private') send(302, { location: 'https://metadata.test/latest' });
    else if (path === '/to-ip') send(302, { location: 'https://169.254.169.254/latest' });
    else if (path === '/to-http') send(302, { location: 'http://good.test/json' });
    else if (path === '/to-other') send(302, { location: 'https://other.test/echo' });
    else if (path === '/bad-location') send(302, { location: 'https://[bad' });
    else if (path === '/reset') {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' });
      res.write('{"a":');
      setTimeout(() => res.destroy(), 20);
    } else if (path === '/to-json') send(302, { location: '/json' });
    else if (path === '/echo') send(200, { 'content-type': 'application/json' }, JSON.stringify(req.headers));
    else send(404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const pinned: string[] = [];
  return {
    pinned,
    transport: (options) => {
      pinned.push(String(options.host));
      return request({
        host: '127.0.0.1',
        port,
        path: options.path,
        method: options.method,
        headers: options.headers,
        signal: options.signal,
      });
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};
