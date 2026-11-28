import { describe, expect, it } from 'vitest';
import { idempotencyKey, textMessageOf } from './update.ts';

const update = (message: object) => ({ update_id: 9, message });
const text = { from: { id: 7 }, chat: { id: 7, type: 'private' }, text: '/start 23456789' };

describe('textMessageOf', () => {
  it('reads a private text message', () =>
    expect(textMessageOf(update(text))).toEqual({
      updateId: 9,
      telegramUser: '7',
      chatId: '7',
      text: '/start 23456789',
    }));

  it.each([
    ['a group chat', update({ ...text, chat: { id: -100, type: 'group' } })],
    ['a bot sender', update({ ...text, from: { id: 7, is_bot: true } })],
    ['a message without text', update({ from: text.from, chat: text.chat })],
    ['an update without a message', { update_id: 9 }],
    ['a negative user id', update({ ...text, from: { id: -1 } })],
    ['an update id that is not an integer', { update_id: 1.5, message: text }],
    ['text over 4096 characters', update({ ...text, text: 'x'.repeat(4097) })],
    ['null', null],
    ['a string', 'hello'],
  ])('reads nothing from %s', (_name, body) => expect(textMessageOf(body)).toBeNull());
});

describe('idempotencyKey', () => {
  it('is the same for the same update and differs between updates', () => {
    expect(idempotencyKey(9)).toBe(idempotencyKey(9));
    expect(idempotencyKey(9)).not.toBe(idempotencyKey(10));
  });
});
