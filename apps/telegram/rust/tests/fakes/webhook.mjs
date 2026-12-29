import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import vectors from '../fixtures/vectors.json' with { type: 'json' };
import { answer, base, bot, launch, listen, secret, token } from './common.mjs';

const run = (args, extra) =>
  spawnSync(process.argv[2], args, {
    env: { ...base, API_INTERNAL_URL: 'http://127.0.0.1:1', ...extra },
    encoding: 'utf8',
    timeout: 5000,
  });
for (const [overrides, message] of vectors.env) {
  const result = run([], overrides);
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), message);
}
for (const web of [
  '',
  '//bad',
  'http://app.example.org',
  'https://user@app.example.org',
  'https://app.example.org/path',
]) {
  assert.equal(run([], { WEB_PUBLIC_ORIGIN: web }).status, 1);
}
const setup = run(['setup', '--dry-run'], { TELEGRAM_BOT_TOKEN: bot });
assert.equal(setup.status, 0);
for (const value of [bot, token, secret]) assert(!setup.stdout.includes(value));
assert.match(setup.stdout, /setWebhook/);
let response;
const calls = [];
const api = await listen((req, res, body) => {
  assert(req.headers.authorization === 'Bearer ' + token);
  calls.push([req.url, req.method, req.headers['idempotency-key'] ?? null, body]);
  if (req.url.includes('status') && response?.[0] === 204) return answer(res, 200, { unreadAlerts: 3, activeRules: 5 });
  answer(res, ...(response ?? [404]));
});
const app = await launch(api, { TELEGRAM_BOT_TOKEN: '' });
try {
  await app.ready();
  for (const key of ['', 'x'.repeat(40)]) assert.equal((await app.post('{bad', key)).status, 401);
  assert.equal((await app.post('{bad')).status, 400);
  assert.equal((await app.post({ pad: 'x'.repeat(70000) })).status, 413);
  assert.equal(await (await app.post({ update_id: 10, edited_message: {} })).text(), '');
  const group = {
    update_id: 3,
    message: { from: { id: 7, is_bot: false }, chat: { id: -10, type: 'group' }, text: '/status' },
  };
  assert.deepEqual(await (await app.post(group)).json(), {
    method: 'sendMessage',
    chat_id: '-10',
    parse_mode: 'HTML',
    text: 'Open a private chat with INVICTUS to get your alerts.',
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [[{ text: 'Open INVICTUS', style: 'primary', url: 'https://app.example.org/' }]] },
  });
  assert.equal(await (await app.post(group)).text(), '');
  for (const [payload, reply, expected, old] of vectors.webhook) {
    response = reply;
    const result = await app.post(payload);
    assert.equal(result.status, 200);
    const text = await result.text();
    assert.equal(Boolean(text), Boolean(old));
    if (old) {
      const current = JSON.parse(text);
      assert.equal(current.chat_id, old.chat_id);
      assert.equal(current.method, old.method);
      assert.equal(current.parse_mode, 'HTML');
    }
    const extra =
      payload.message.text === '/start' || reply?.[0] === 204
        ? [['/v1/telegram/status?telegramUser=7', 'GET', null, null]]
        : [];
    assert.deepEqual(calls.splice(0), [...expected, ...extra]);
  }
  for (const [count, received] of vectors.unicode) {
    const payload = structuredClone(vectors.webhook[0][0]);
    payload.message.text = '🌐'.repeat(count);
    assert.equal(Boolean(await (await app.post(payload)).text()), received);
  }
  console.log('TypeScript vectors passed for environment, admission, API requests and Unicode');
} finally {
  app.child.kill();
  await app.done;
  api.close();
}
