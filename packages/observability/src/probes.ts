import { createServer, type ServerResponse } from 'node:http';

export type ProbeOptions = {
  host: string;
  port: number;
  /** True once the process may receive work: its stores answer and it is not halted. A throw counts as false. */
  ready: () => Promise<boolean>;
  /** Set while the process drains: `/readyz` answers 503 from then on, `/livez` keeps answering. */
  lifecycle: { draining: boolean };
  /** A readiness check that has not answered by then counts as false, so a hung store cannot hang its probe. */
  timeoutMs: number;
};

const send = (response: ServerResponse, status: number, body: string) => {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(body);
};

/**
 * `/livez` (the process runs) and `/readyz` (it should receive work) for a process with no HTTP server of its own,
 * the same two paths the api serves. Nothing else is answered. Not for the public network: the caller binds it to a
 * private address or leaves its port unpublished.
 */
export async function serveProbes(options: ProbeOptions): Promise<{ close: () => Promise<void> }> {
  const { host, port, ready, lifecycle, timeoutMs } = options;
  const server = createServer((request, response) => {
    if (request.method !== 'GET') return send(response, 405, '{"status":"method not allowed"}');
    const path = request.url?.split('?', 1)[0];
    if (path === '/livez') return send(response, 200, '{"status":"ok"}');
    if (path !== '/readyz') return send(response, 404, '{"status":"not found"}');
    if (lifecycle.draining) return send(response, 503, '{"status":"unavailable"}');
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(resolve, timeoutMs, false);
    });
    void Promise.race([ready().catch(() => false), late]).then((ok) => {
      clearTimeout(timer);
      send(response, ok ? 200 : 503, ok ? '{"status":"ok"}' : '{"status":"unavailable"}');
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host, port }, resolve);
  });
  return {
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}
