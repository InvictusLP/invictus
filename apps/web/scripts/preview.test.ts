import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { problemSchema } from '@invictus/schemas';
import { expect, it } from 'vitest';

// Only the preview's upstream name fails to resolve, whatever network the test runs on.
const noUpstream = `data:text/javascript,${encodeURIComponent(
  `import dns from 'node:dns';
  const { lookup } = dns;
  dns.lookup = (name, options, done) =>
    name === 'api' ? process.nextTick(done, new Error('no upstream')) : lookup(name, options, done);`,
)}`;

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

it('answers a missing API with the problem contract', async () => {
  const root = await mkdtemp(join(tmpdir(), 'invictus-preview-'));
  await mkdir(join(root, 'out'));
  await writeFile(join(root, 'out/_shells.json'), '{"pages":{}}');
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const script = fileURLToPath(new URL('./preview.mjs', import.meta.url));
  const preview = spawn(process.execPath, ['--import', noUpstream, script, '--rust-api'], {
    cwd: root,
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = once(preview, 'exit');
  try {
    await Promise.race([
      once(preview.stdout, 'data'),
      exited.then(() => Promise.reject(new Error('The preview stopped before it listened'))),
    ]);
    const response = await fetch(`${origin}/v1/pools`, { signal: AbortSignal.timeout(3000) });
    expect(response.status).toBe(502);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(problemSchema.parse(await response.json())).toEqual({
      type: 'about:blank',
      title: 'API unavailable',
      status: 502,
      code: 'unavailable',
    });
  } finally {
    preview.kill();
    await exited;
    await rm(root, { recursive: true, force: true });
  }
});
