// A real Rust bot test binary, the API parity server and a loopback Bot API.
// argv[2] is the test binary, argv[3] the internal listener's ephemeral port.
import assert from 'node:assert/strict';
import { answer, bot, launch, listen, until } from './common.mjs';

const port = Number(process.argv[3]);
assert(Number.isInteger(port) && port > 0 && port <= 65535);
const methods = [];
let card;
const telegram = await listen((req, res, body) => {
  assert(req.url.startsWith('/bot' + bot + '/'));
  const method = req.url.split('/').at(-1);
  methods.push(method);
  if (method === 'answerCallbackQuery' || method === 'sendChatAction')
    return answer(res, 200, { ok: true, result: true });
  assert.equal(body.chat_id, '7');
  if (method === 'editMessageText') assert.equal(body.message_id, 71);
  else assert.equal(method, 'sendMessage');
  assert.equal(body.parse_mode, 'HTML');
  assert([...body.text].length <= 4096);
  const buttons = body.reply_markup.inline_keyboard.flat();
  for (const button of buttons) if (button.callback_data) assert(Buffer.byteLength(button.callback_data) <= 64);
  card = body;
  return answer(res, 200, { ok: true, result: { message_id: 71 } });
});
let app;
try {
  app = await launch(
    { address: () => ({ port }) },
    { TEST_BOT_PORT: String(telegram.address().port), TELEGRAM_BOT_TOKEN: bot, SERVICE_TOKEN: 'x'.repeat(32) },
    ['--exact', 'process::child', '--nocapture'],
  );
  await app.ready();
  await until(() => card);
  assert.match(card.text, /Price moved/);
  const button = (label) => card.reply_markup.inline_keyboard.flat().find((b) => b.text === label);
  assert.equal(button('Open position').url, 'https://app.example.org/positions');
  assert.equal(button('Mark read').callback_data, 'v1:read:notice-fired');
  const tap = async (label, update_id) => {
    const data = button(label)?.callback_data;
    assert(data, label);
    methods.length = 0;
    const result = await app.post({
      update_id,
      callback_query: {
        id: String(update_id),
        from: { id: 7, is_bot: false },
        message: { message_id: 71, date: 1800000000, chat: { type: 'private', id: 7 } },
        data,
      },
    });
    assert.equal(result.status, 200);
    assert.equal(methods[0], 'answerCallbackQuery');
    assert.equal(methods.at(-1), 'editMessageText');
  };
  await tap('Mute this rule', 300);
  await tap('8 h', 301);
  assert.match(card.text, /Mute ends/);
  app.child.stdin.end('\n');
  assert.equal((await app.done)[0], 0);
} finally {
  if (app && app.child.exitCode === null) app.child.kill();
  telegram.close();
}
