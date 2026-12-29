import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
export const token = 's'.repeat(40);
export const secret = 'w'.repeat(40);
export const bot = '123:' + 'x'.repeat(35);
export const base = {
  INVICTUS_ENV: 'local',
  SERVICE_TOKEN: token,
  TELEGRAM_HOST: '127.0.0.1',
  TELEGRAM_WEBHOOK_SECRET: secret,
  WEB_PUBLIC_ORIGIN: 'https://app.example.org',
  DELIVERY_POLL_MS: '1000',
  API_TIMEOUT_MS: '1600',
};
export async function listen(handler) {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    await handler(req, res, body ? JSON.parse(body) : null);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}
export function answer(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
  res.end(JSON.stringify(data));
}
export async function until(check) {
  for (let n = 0; n < 300; n++) {
    if (await check()) return;
    await delay(30);
  }
  assert.fail('Condition timed out');
}
export async function launch(api, extra = {}, args = []) {
  const temp = await listen(() => {});
  const port = temp.address().port;
  await new Promise((resolve) => temp.close(resolve));
  const url = 'http://127.0.0.1:' + port;
  const child = spawn(process.argv[2], args, {
    env: {
      ...base,
      TELEGRAM_PORT: String(port),
      API_INTERNAL_URL: 'http://127.0.0.1:' + api.address().port + '/ignored',
      ...extra,
    },
  });
  let log = '';
  child.stdout.on('data', (b) => {
    log += b;
  });
  child.stderr.on('data', (b) => {
    log += b;
  });
  const done = once(child, 'exit');
  const timer = setTimeout(() => child.kill(), 45000);
  child.once('exit', () => clearTimeout(timer));
  const post = (body, key = secret) =>
    fetch(url + '/telegram/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key ? { 'x-telegram-bot-api-secret-token': key } : {}) },
      body: typeof body === 'string' ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(6000),
    });
  const ready = async () => {
    await until(() =>
      fetch(url + '/livez').then(
        (r) => r.ok,
        () => false,
      ),
    );
    assert.equal((await fetch(url + '/readyz')).status, 200);
  };
  return { child, post, ready, done, log: () => log };
}
