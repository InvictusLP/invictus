import { type ChildProcess, spawn } from 'node:child_process';
import { get } from 'node:http';
import { connect, createServer } from 'node:net';
import { afterEach, expect, test } from 'vitest';

let child: ChildProcess | undefined;
afterEach(() => {
  child?.kill();
});

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() =>
        typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no port')),
      );
    });
  });

const read = (port: number, path: string) =>
  new Promise<{ status: number | undefined; type: string | undefined; text: string }>((resolve, reject) => {
    get({ host: '127.0.0.1', port, path }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        text += chunk;
      });
      response.on('end', () => resolve({ status: response.statusCode, type: response.headers['content-type'], text }));
    }).on('error', reject);
  });

// The server runs under plain Node, as `pnpm mock:server` starts it: a source file only Vitest can resolve fails here.
test.each(['HTTP', 'upgrade'])('the mock server survives a malformed %s target', { timeout: 30_000 }, async (kind) => {
  const port = await freePort();
  const started = spawn(process.execPath, ['--import', './mocks/alias.ts', 'mocks/server.ts'], {
    env: { ...process.env, MOCK_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child = started;
  let output = '';
  started.stderr.on('data', (chunk) => {
    output += chunk;
  });
  await new Promise<void>((resolve, reject) => {
    let announced = '';
    started.stdout.on('data', (chunk) => {
      announced += chunk;
      if (announced.includes(`:${port}`)) resolve();
    });
    started.once('exit', (code) => reject(new Error(`mock server exited with ${code}: ${output}`)));
  });
  const malformed = await new Promise<string>((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port }, () => {
      const headers = kind === 'upgrade' ? 'Connection: Upgrade\r\nUpgrade: websocket' : 'Connection: close';
      socket.write(`GET //[ HTTP/1.1\r\nHost: localhost\r\n${headers}\r\n\r\n`);
    });
    let response = '';
    socket.setEncoding('utf8');
    socket.setTimeout(5000, () => socket.destroy(new Error('malformed request timed out')));
    socket.on('data', (chunk) => {
      response += chunk;
    });
    socket.on('error', reject);
    socket.on('end', () => resolve(response));
  });
  expect(malformed).toMatch(/^HTTP\/1\.1 400 Bad Request\r\n/);
  if (kind === 'HTTP') {
    expect(malformed).toContain('application/problem+json');
    expect(malformed).toContain('bad_request');
  }
  const response = await read(port, '/v1/network');
  expect(response.status).toBe(200);
  expect(response.type).toContain('application/json');
  expect(JSON.parse(response.text)).toHaveProperty('chains');
});
