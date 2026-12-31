import assert from 'node:assert/strict';
import { answer, bot, launch, listen, token } from './common.mjs';

const exact = (value) => ({ status: 'exact', value });
const position = {
  id: 'base:uni:test',
  pool: { base: { symbol: 'ETH' }, quote: { symbol: 'USDC' }, identity: { chain: 'base' } },
  state: 'in-range',
  rangeLow: exact('20'),
  rangeHigh: exact('30.0'),
  price: exact('25.00'),
  valueUsd: { status: 'stale', value: '9007199254740993.21' },
  unclaimedUsd: { status: 'disputed' },
};
const rule = {
  id: 'rule-0001',
  kind: 'price-move',
  revision: 17,
  enabled: true,
  mutedUntil: null,
  delivery: { quietHours: { from: '22:00', to: '07:00', timeZone: 'UTC' }, digest: 'daily' },
};
const data = {
  'positions?limit=1': { positions: [position], nextCursor: 'abcdefghijklmnopqrstuv' },
  'positions?limit=1&cursor=abcdefghijklmnopqrstuv': { positions: [], nextCursor: null },
  'inbox?limit=5': { unread: 1, items: [{ title: 'A < B', read: false, at: 1800000000 }] },
  'rules?limit=5': { rules: [rule] },
  'rules/rule-0001': rule,
  'result?period=7d': {
    period: '7d',
    realizedUsd: exact('0'),
    realizedAllTimeUsd: { status: 'disputed' },
    activeLiquidityUsd: exact('25'),
    unclaimedFeesUsd: { status: 'unavailable' },
    totalPnlUsd: { status: 'provisional', value: '3' },
  },
  wallets: { totalUsd: exact('25'), wallets: [{ name: 'Test & main', address: '0xabc', valueUsd: exact('25') }] },
  'sessions?limit=5': { sessions: [{ device: 'Browser', lastSeenAt: 1800000000 }] },
};
let id = 100;
let writes = 0;
let sent;
let methods = [];
let mute;
const api = await listen((req, res, body) => {
  assert.equal(req.headers.authorization, 'Bearer ' + token);
  const path = req.url.slice('/v1/telegram/'.length);
  if (path === 'deliveries?limit=20') return answer(res, 200, { items: [], nextCursor: null });
  assert.equal(req.headers['x-telegram-user'], '7');
  if (req.method === 'GET') {
    assert(data[path], path);
    return answer(res, 200, data[path]);
  }
  assert.equal(req.headers['idempotency-key'], 'telegram-update-' + id);
  writes++;
  if (path === 'unlink') {
    assert.equal(req.method, 'POST');
    return answer(res, 204);
  }
  assert.equal(req.method, 'PATCH');
  if (path === 'inbox') {
    assert.deepEqual(body, { all: true });
    return answer(res, 200, { unread: 0 });
  }
  assert.equal(path, 'rules/rule-0001');
  assert.equal(body.revision, rule.revision);
  if (typeof mute === 'number') assert(Math.abs(body.mutedUntil - Math.floor(Date.now() / 1000) - mute * 3600) < 3);
  else if (mute === null) assert.equal(body.mutedUntil, null);
  else assert.equal(body.enabled, mute);
  Object.assign(rule, body, { revision: body.revision + 1 });
  return answer(res, 200, rule);
});
const telegram = await listen((req, res, body) => {
  const method = req.url.split('/').at(-1);
  methods.push(method);
  if (method === 'answerCallbackQuery' || method === 'sendChatAction')
    return answer(res, 200, { ok: true, result: true });
  assert.equal(body.chat_id, '7');
  if (method === 'editMessageText') assert.equal(body.message_id, 17);
  assert.equal(body.parse_mode, 'HTML');
  const clean = body.text.replace(/<(b|code)>([^<>]*)<\/\1>/g, '$2');
  assert(!/[<>]|&(?!(?:amp|lt|gt|quot);)/.test(clean));
  assert([...clean].length <= 4096);
  const buttons = body.reply_markup.inline_keyboard.flat();
  assert(buttons.filter((b) => b.style).length <= 1);
  for (const button of buttons) {
    if (button.callback_data) assert(Buffer.byteLength(button.callback_data) <= 64);
    else if (button.url) assert.equal(new URL(button.url).origin, 'https://app.example.org');
    else assert(button.copy_text.text.length <= 256);
  }
  sent = body;
  return answer(res, 200, { ok: true, result: { message_id: 17 } });
});
const app = await launch(api, { TEST_BOT_PORT: String(telegram.address().port), TELEGRAM_BOT_TOKEN: bot }, [
  '--exact',
  'process::child',
  '--nocapture',
]);
const chat = { id: 7, type: 'private' };
const from = { id: 7, is_bot: false };
async function post(input) {
  methods = [];
  const reply = await app.post({ ...input, update_id: ++id });
  assert.equal(reply.status, 200);
  if (input.callback_query) assert.equal(methods[0], 'answerCallbackQuery');
  assert.equal(methods.at(-1), input.callback_query ? 'editMessageText' : 'sendMessage');
}
const command = (text) => post({ message: { text, chat, from } });
const tap = async (text) => {
  const button = sent.reply_markup.inline_keyboard.flat().find((b) => b.text === text);
  assert(button?.callback_data, text);
  await post({
    callback_query: {
      id: String(id),
      from,
      message: { date: 1800000000, chat, message_id: 17 },
      data: button.callback_data,
    },
  });
};
const cb = (text, action) => ({ text, callback_data: 'v1:' + action });
const home = [cb('Home', 'home')];
const golden = (text, inline_keyboard, extra = {}) =>
  assert.deepEqual(sent, {
    chat_id: '7',
    parse_mode: 'HTML',
    text,
    reply_markup: { inline_keyboard },
    link_preview_options: { is_disabled: true },
    ...extra,
  });
try {
  await app.ready();
  await command('/positions');
  golden(
    '<b>ETH / USDC</b> · in range\nbase\n\n<code>$20 ├─────●─────┤ $30.0</code>\nPrice now  $25.00\nValue  $9007199254740993.21 (stale)\nUnclaimed fees  disputed',
    [
      [{ text: 'Open position', style: 'primary', url: 'https://app.example.org/positions?id=base%3Auni%3Atest' }],
      [cb('Next', 'positions:abcdefghijklmnopqrstuv')],
      home,
    ],
  );
  await tap('Next');
  golden('<b>Positions</b>\nYou have no open positions.', [[cb('First', 'positions')], home], { message_id: 17 });
  await command('/result');
  golden(
    '<b>Your result</b> · 7d\n\nRealized  $0\nAll time realized  disputed\nActive liquidity  $25\nUnclaimed fees  unavailable\nTotal profit or loss  $3 (provisional)',
    [home],
  );
  await command('/wallet');
  golden(
    '<b>Wallet</b> · Test &amp; main\n<code>0xabc</code>\n\nValue  $25\nAll wallets  $25',
    [[{ text: 'Copy address', style: 'primary', copy_text: { text: '0xabc' } }], home],
    { protect_content: true },
  );
  await command('/sessions');
  golden('<b>Sessions</b>\n\nBrowser\nLast active 15 Jan 2027, 08:00 UTC', [home]);
  await command('/alerts');
  golden('<b>Alerts</b> · 1 unread\n\n<b>A &lt; B</b>\n15 Jan 2027, 08:00 UTC', [
    [{ ...cb('Mark all read', 'read'), style: 'primary' }],
    [cb('Manage rules', 'rules')],
    home,
  ]);
  await tap('Mark all read');
  golden('<b>Marked as read</b>\nUnread alerts · 0', [[cb('Alerts', 'alerts')], home], { message_id: 17 });
  await tap('Alerts');
  await tap('Manage rules');
  golden(
    '<b>Alert rules</b>\nChoose a rule to change it.\n\n1. price move · on',
    [[cb('Rule 1', 'rule:rule-0001')], home],
    { message_id: 17 },
  );
  await tap('Rule 1');
  const change = (label, action) => cb(label, action + ':rule-0001:17');
  golden(
    '<b>price move</b>\nMute is off\nQuiet hours  22:00–07:00 UTC\nDigest  daily',
    [
      [change('Mute 1 h', '1h'), change('8 h', '8h'), change('24 h', '24h')],
      [change('Unmute', 'unmute'), change('Disable', 'off')],
      [cb('Rules', 'rules'), cb('Home', 'home')],
    ],
    { message_id: 17 },
  );
  for (const [label, value] of [
    ['Mute 1 h', 1],
    ['8 h', 8],
    ['24 h', 24],
    ['Unmute', null],
    ['Disable', false],
    ['Enable', true],
  ]) {
    mute = value;
    await tap(label);
  }
  await command('/settings');
  golden('<b>Settings</b>\n\n1. price move · on\nQuiet hours  22:00–07:00 UTC\nDigest  daily', [
    [{ text: 'Change on the web', style: 'primary', url: 'https://app.example.org/alerts' }],
    [cb('Sessions', 'sessions'), cb('Unlink', 'disconnect')],
    home,
  ]);
  await tap('Unlink');
  golden(
    '<b>Unlink this chat?</b>\nYou’ll stop receiving alerts here. Your rules and inbox will stay in your account.',
    [[{ ...cb('Unlink this chat', 'unlink'), style: 'danger' }], [cb('Cancel', 'settings')]],
    { message_id: 17 },
  );
  await tap('Cancel');
  assert.equal(writes, 7);
  await tap('Unlink');
  await tap('Unlink this chat');
  assert.equal(writes, 8);
  assert.match(sent.text, /This chat is unlinked/);
  await command('/web');
  assert.match(sent.text, /manage your account/);
  app.child.stdin.end('\n');
  assert.equal((await app.done)[0], 0);
  console.log('Linked account screens, revisioned writes and unlink confirmation passed');
} finally {
  if (app.child.exitCode === null) app.child.kill();
  api.close();
  telegram.close();
}
