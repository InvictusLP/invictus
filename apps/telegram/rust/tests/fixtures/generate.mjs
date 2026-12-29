// Run with Node 24 from the workspace after pnpm install.
import { writeFileSync } from 'node:fs';
import { apiClient } from '../../../src/api/client.ts';
import { telegramSender } from '../../../src/delivery/telegram.ts';
import { loadEnv } from '../../../src/env.ts';
import { buildServer } from '../../../src/server.ts';

const secret = 'w'.repeat(40);
const token = 's'.repeat(40);
const origin = 'http://api:8081';
const bot = `123:${'x'.repeat(35)}`;
const calls = [];
let response;
const api = apiClient({
  origin,
  token,
  timeoutMs: 1000,
  send: async (url, init) => {
    calls.push([
      url.slice(origin.length),
      init.method,
      init.headers['idempotency-key'] ?? null,
      init.body ? JSON.parse(init.body) : null,
    ]);
    return new Response(response[1] === undefined ? null : JSON.stringify(response[1]), { status: response[0] });
  },
});
const app = buildServer({ webhookSecret: secret, api });
const webhook = [];
const message = { from: { id: 7 }, chat: { id: -8, type: 'private' } };
for (const [text, answer, change = {}] of [
  ['/help@invictus_bot'],
  ['/status 42'],
  ['/start'],
  ['/start 1234567'],
  ['/start 123456789'],
  ['/start 2345678!'],
  ['hi /start 23456789'],
  ['/start ilou1234'],
  ...[204, 404, 409, 500, 302].map((status) => ['/START@bot  abcdefgh  ', [status]]),
  ...[
    [200, { unreadAlerts: 1, activeRules: 2 }],
    [200, { unreadAlerts: 0, activeRules: 1 }],
    [200, { unreadAlerts: -1, activeRules: 2 }],
    [200, { unreadAlerts: 1, activeRules: 1, extra: true }],
    [200, {}],
    [404],
    [503],
  ].map((answer) => ['/Status@bot ', answer]),
  ['hello', null, { from: { id: -1 } }],
  ['hello', null, { from: { id: 7, is_bot: true } }],
  ['hello', null, { chat: { id: 7, type: 'group' } }],
  [null],
  ['hello', null, { from: { id: 2 ** 53 } }],
]) {
  response = answer;
  const payload = { update_id: 9, message: { ...message, text, ...change } };
  const result = await app.inject({
    method: 'POST',
    url: '/telegram/webhook',
    headers: { 'x-telegram-bot-api-secret-token': secret },
    payload,
  });
  webhook.push([payload, answer, calls.splice(0), result.body ? result.json() : null]);
}
const unicode = [];
for (const count of [4096, 4097]) {
  const result = await app.inject({
    method: 'POST',
    url: '/telegram/webhook',
    headers: { 'x-telegram-bot-api-secret-token': secret },
    payload: { update_id: 9, message: { ...message, text: '🌐'.repeat(count) } },
  });
  unicode.push([count, Boolean(result.body)]);
}
await app.close();
const sends = [];
for (const [status, seconds] of [
  [200],
  [400],
  [403],
  [429, 12],
  [429, 99999],
  [429, -1],
  [429, '5'],
  [429],
  [502],
  [302],
  [null],
]) {
  const send = telegramSender({
    token: bot,
    timeoutMs: 1000,
    send: async () => {
      if (!status) throw new Error('offline');
      return Response.json({ parameters: { retry_after: seconds } }, { status });
    },
  });
  sends.push([status, seconds, await send('7', 'hello')]);
}
const env = [];
for (const overrides of [
  { TELEGRAM_BOT_TOKEN: 'bad' },
  { INVICTUS_ENV: 'test' },
  { SERVICE_TOKEN: 'short', TELEGRAM_PORT: '0' },
  { TELEGRAM_WEBHOOK_SECRET: 'short' },
  { API_INTERNAL_URL: 'ftp://api' },
  { DELIVERY_POLL_MS: '999', API_TIMEOUT_MS: '30001' },
  { TELEGRAM_HOST: '' },
]) {
  try {
    loadEnv({
      INVICTUS_ENV: 'local',
      SERVICE_TOKEN: token,
      API_INTERNAL_URL: origin,
      TELEGRAM_WEBHOOK_SECRET: secret,
      ...overrides,
    });
  } catch (error) {
    env.push([overrides, error.message]);
    continue;
  }
  throw new Error('expected invalid environment');
}
writeFileSync(new URL('vectors.json', import.meta.url), `${JSON.stringify({ webhook, unicode, sends, env })}\n`);
