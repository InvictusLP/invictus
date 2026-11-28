import { request } from 'node:http';
import { type AddressInfo, createServer } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { serveProbes } from './probes.ts';

const open: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((probes) => probes.close()));
});

// Port 0 would hide the bound port from `serveProbes`, so each test takes a free one first.
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function start(ready: () => Promise<boolean>, timeoutMs = 200) {
  const port = await freePort();
  const lifecycle = { draining: false };
  open.push(await serveProbes({ host: '127.0.0.1', port, ready, lifecycle, timeoutMs }));
  const get = async (path: string, method = 'GET') => {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const call = request({ host: '127.0.0.1', port, path, method }, (response) => {
        let body = '';
        response.on('data', (chunk) => (body += chunk));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
      });
      call.on('error', reject);
      call.end();
    });
  };
  return { get, lifecycle };
}

describe('serveProbes', () => {
  it('answers /livez whatever the stores do, and /readyz from the readiness check', async () => {
    const stores = { up: true };
    const { get } = await start(async () => stores.up);
    expect((await get('/livez')).status).toBe(200);
    expect((await get('/readyz')).status).toBe(200);
    stores.up = false;
    expect((await get('/livez')).status).toBe(200);
    expect(await get('/readyz')).toEqual({ status: 503, body: '{"status":"unavailable"}' });
  });

  it('fails closed when the check throws or does not answer in time', async () => {
    const thrown = await start(async () => {
      throw new Error('store down');
    });
    expect((await thrown.get('/readyz')).status).toBe(503);
    const hung = await start(() => new Promise<boolean>(() => {}), 50);
    expect((await hung.get('/readyz')).status).toBe(503);
  });

  it('turns /readyz away while draining but keeps /livez', async () => {
    const { get, lifecycle } = await start(async () => true);
    lifecycle.draining = true;
    expect((await get('/readyz')).status).toBe(503);
    expect((await get('/livez')).status).toBe(200);
  });

  it('answers nothing else', async () => {
    const { get } = await start(async () => true);
    expect((await get('/metrics')).status).toBe(404);
    expect((await get('/readyz', 'POST')).status).toBe(405);
  });
});
