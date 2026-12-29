import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { screens } from '../fixtures/screens.mjs';
import { answer, bot, launch, listen, secret, token, until } from './common.mjs';

const counts = { unreadAlerts: 3, activeRules: 5 };
const calls = [],
  acks = [],
  messages = [],
  times = [],
  pulls = [];
let pending = [],
  link = 204,
  status = 404,
  slow = false,
  failAck = false,
  setup = true;
let send = async () => [200, { ok: true, result: { message_id: 70 } }];
const stopped = [];
let last;
let tooOld = false;
let tapped;
const api = await listen(async (req, res, body) => {
  assert(req.headers.authorization === 'Bearer ' + token);
  if (req.url === '/v1/telegram/deliveries?limit=20') {
    pulls.push(Date.now());
    if (pulls.length === 1) return answer(res, 503);
    return answer(res, 200, { items: pending, nextCursor: null });
  }
  if (req.url === '/v1/telegram/unreachable') {
    const key = req.headers['idempotency-key'];
    const item = pending.find((delivery) => `unreachable-${delivery.id}` === key);
    assert(item, 'Unreachable event must identify a pending delivery');
    assert.equal(req.method, 'POST');
    assert.equal(req.headers['x-telegram-user'], item.telegramUser);
    stopped.push(key);
    return answer(res, 204);
  }
  if (req.url.endsWith('/ack')) {
    const id = req.url.split('/').at(-2);
    assert.equal(req.headers['idempotency-key'], 'ack-' + id);
    assert.equal(req.method, 'POST');
    acks.push(id);
    if (failAck) {
      failAck = false;
      return answer(res, 500);
    }
    pending = pending.filter((item) => item.id !== id);
    return answer(res, 204);
  }
  calls.push(req.url);
  if (req.url === '/v1/telegram/link') {
    assert.deepEqual(body, { code: 'ABCDEFGH', chatId: '7', telegramUser: '7' });
    assert.equal(req.headers['idempotency-key'], 'telegram-update-9');
    return answer(res, link);
  }
  assert.equal(req.url, '/v1/telegram/status?telegramUser=7');
  if (slow) await delay(700);
  answer(res, status, counts);
});
function check(body) {
  const buttons = body.reply_markup?.inline_keyboard.flat() ?? [];
  assert(buttons.filter((b) => b.style).length <= 1);
  for (const button of buttons) {
    if (button.url) assert.equal(new URL(button.url).origin, 'https://app.example.org');
    else
      assert(
        Buffer.byteLength(button.callback_data) <= 64 &&
          /^v1:(home|help|positions|result|alerts|wallet|settings)$/.test(button.callback_data),
      );
  }
  let text = body.text;
  if (body.parse_mode) {
    assert.equal(body.parse_mode, 'HTML');
    text = text
      .replace(/^<b>([^<>]*)<\/b>/, '$1')
      .replace(/<tg-time unix="\d+" format="Dt">([^<>]*)<\/tg-time>$/, '$1');
    assert(!/[<>]|&(?!(?:amp|lt|gt|quot);)/.test(text));
    text = text.replace(/&(?:amp|lt|gt|quot);/g, 'x');
  }
  assert([...text].length > 0 && [...text].length <= 4096);
}
const telegram = await listen(async (req, res, body) => {
  assert(!req.headers.authorization);
  assert(req.url.startsWith('/bot' + bot + '/'));
  const method = req.url.split('/').at(-1);
  calls.push(method);
  if (setup) {
    if (method === 'setWebhook') {
      assert(body.secret_token === secret);
      assert.deepEqual(body.allowed_updates, ['message', 'callback_query']);
      assert.equal(body.url, 'https://app.example.org/telegram/webhook');
    }
    if (method === 'setChatMenuButton') assert.deepEqual(body, { menu_button: { type: 'commands' } });
    return answer(res, 200, { ok: true, result: true });
  }
  if (method === 'answerCallbackQuery' || method === 'sendChatAction')
    return answer(res, 200, { ok: true, result: true });
  check(body);
  const now = Date.now();
  assert(times.filter(([t]) => now - t < 990).length < 30);
  assert(!times.some(([t, id]) => id === body.chat_id && now - t < 950));
  times.push([now, body.chat_id]);
  const { chat_id, message_id, ...screen } = body;
  messages.push(screen);
  if (chat_id === '7') {
    if (method === 'editMessageText') {
      assert.equal(message_id, tapped);
      if (tooOld) return answer(res, 400, { description: "Bad Request: message can't be edited" });
      if (JSON.stringify(screen) === JSON.stringify(last))
        return answer(res, 400, { ok: false, description: 'Bad Request: message is not modified' });
    } else {
      assert.equal(method, 'sendMessage');
      assert.equal(message_id, undefined);
    }
    last = screen;
    return answer(res, 200, { ok: true, result: { message_id: 77 } });
  }
  assert.equal(method, 'sendMessage');
  answer(res, ...(await send(body)));
});
const start = (extra = {}) =>
  launch(api, { TEST_BOT_PORT: String(telegram.address().port), TELEGRAM_BOT_TOKEN: bot, ...extra }, [
    '--exact',
    'process::child',
    '--nocapture',
  ]);
const delivery = (n, user = '8') => ({
  id: 'delivery-' + n,
  telegramUser: user,
  kind: 'alert',
  text: 'ETH & USDC\n<a>\nSecond item',
  href: '/positions?id=7',
  createdAt: 1800000000,
});
let app;
try {
  app = await start({ TEST_SETUP: 'setup' });
  assert.equal((await app.done)[0], 0);
  assert.deepEqual(calls.splice(0), ['setMyCommands', 'setMyDescription', 'setChatMenuButton', 'setWebhook']);
  setup = false;
  app = await start();
  await app.ready();
  const post = async (payload) => assert.equal((await app.post({ update_id: 9, ...payload })).status, 200);
  const command = (text) => post({ message: { chat: { id: 7, type: 'private' }, from: { id: 7 }, text } });
  const tap = (data, id = 77, user = 7) => {
    tapped = id;
    return post({
      callback_query: {
        id: 'q',
        from: { id: user, is_bot: false },
        message: { chat: { type: 'private', id: 7 }, message_id: id, date: 1800000000 },
        data,
      },
    });
  };
  for (const [text, screen, code] of [
    ['/start', 'welcome'],
    ['/start abcdefgh', 'invalid', 404],
    ['abcdefgh', 'taken', 409],
    ['abcdefgh', 'failed', 500],
    ['abcdefgh', 'linked', 204],
    ['/menu', 'home'],
    ['/status', 'home'],
    ['other', 'unknown'],
    ['/help', 'help'],
  ]) {
    link = code;
    if (code === 204) status = 200;
    calls.length = 0;
    await command(text);
    assert.deepEqual(last, screens[screen]);
    assert.equal(calls.at(-1), 'sendMessage');
  }
  calls.length = 0;
  await tap('v1:home');
  assert.deepEqual(calls.splice(0), ['answerCallbackQuery', '/v1/telegram/status?telegramUser=7', 'editMessageText']);
  await tap('v1:home');
  await tap('v1:help', 33);
  assert.deepEqual(last, screens.help);
  tooOld = true;
  await tap('v1:home');
  tooOld = false;
  assert.equal(calls.at(-1), 'sendMessage');
  assert.deepEqual(last, screens.home);
  calls.length = 0;
  await tap('v1:home', 77, 8);
  await tap('v1:home:7');
  await tap('v2:help');
  assert.deepEqual(calls.splice(0), Array(3).fill('answerCallbackQuery'));
  slow = true;
  status = 503;
  await tap('v1:home');
  assert(calls.includes('sendChatAction'));
  assert.deepEqual(last, screens.unavailable);
  slow = false;
  pending = [delivery(1), { ...delivery(2), text: null }];
  const poll = pulls.length;
  await until(() => pulls.length > poll);
  assert.equal(acks.length, 0);
  messages.length = 0;
  failAck = true;
  pending = [delivery(1)];
  await until(() => acks.length === 2);
  assert.deepEqual(acks, ['delivery-1', 'delivery-1']);
  assert.deepEqual(messages.splice(0), [screens.alert]);
  let retry;
  send = async () => {
    if (!retry) {
      retry = Date.now();
      return [429, { ok: false, parameters: { retry_after: 2 } }];
    }
    assert(Date.now() - retry >= 1950);
    return [400, { description: 'Bad Request: chat not found' }];
  };
  pending = [delivery(2), delivery(3)];
  await until(() => pending.length === 0);
  assert.deepEqual(acks.slice(-2), ['delivery-2', 'delivery-3']);
  assert.equal(messages.splice(0).length, 3);
  send = async (body) =>
    body.parse_mode ? [400, { description: "Bad Request: can't parse entities" }] : [200, { ok: true }];
  pending = [delivery(4)];
  await until(() => pending.length === 0);
  assert.deepEqual(messages[0], screens.alert);
  const plain = {
    ...screens.alert,
    text: 'ETH & USDC\n<a>\nSecond item\nhttps://app.example.org/positions?id=7\n\nSaved 15 Jan 2027, 08:00 UTC',
  };
  delete plain.parse_mode;
  delete plain.reply_markup;
  assert.deepEqual(messages[1], plain);
  send = async () => [400, { description: 'Bad Request: invalid button' }];
  pending = [delivery(7, '10')];
  await until(() => acks.includes('delivery-7'));
  assert.equal(times.filter(([, chat]) => chat === '10').length, 2);
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  send = async (body) => {
    if (body.chat_id === '8') {
      await held;
      return [200, { ok: true }];
    }
    return [403, { description: 'Forbidden: bot was blocked by the user' }];
  };
  pending = [delivery(5), { ...delivery(6, '9'), text: '🌐'.repeat(4096) }];
  await until(() => acks.includes('delivery-6'));
  app.child.stdin.end('\n');
  await delay(100);
  assert.equal(app.child.exitCode, null);
  release();
  assert.equal((await app.done)[0], 0);
  assert.equal(acks.at(-1), 'delivery-5');
  assert.deepEqual(stopped, ['unreachable-delivery-2', 'unreachable-delivery-3', 'unreachable-delivery-6']);
  for (const value of [bot, token, secret, 'ETH & USDC']) assert(!app.log().includes(value));
  console.log('Bot API golden screens, callbacks, limits, delivery retries and shutdown passed');
} finally {
  if (app?.child.exitCode === null) app.child.kill();
  api.close();
  telegram.close();
}
