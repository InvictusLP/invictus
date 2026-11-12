import { describe, expect, it, vi } from 'vitest';
import { LINK_INSTRUCTION, type LinkApi, type LinkOutcome, linkCodeOf, replyTo } from './link.ts';

const message = { telegramUser: '7', chatId: '7', text: '/start 23456789' };
const apiAnswering = (outcome: LinkOutcome | Error) =>
  ({
    link: vi.fn(async () => {
      if (outcome instanceof Error) throw outcome;
      return outcome;
    }),
  }) satisfies LinkApi;

describe('linkCodeOf', () => {
  it.each([
    ['/start 23456789', '23456789'],
    ['/start abcdefgh', 'ABCDEFGH'],
    ['/start@invictus_bot 23456789', '23456789'],
    ['/start   23456789  ', '23456789'],
  ])('reads %j', (text, code) => expect(linkCodeOf(text)).toBe(code));

  it.each(['/start', '/start 1234567', '/start 123456789', '/start 2345678!', 'start 23456789', 'hi /start 23456789'])(
    'refuses %j',
    (text) => expect(linkCodeOf(text)).toBeNull(),
  );
});

describe('replyTo', () => {
  it('redeems the code once, with the key it was given', async () => {
    const api = apiAnswering('linked');
    expect(await replyTo(message, 'k1', api)).toMatch(/^Linked/);
    expect(api.link).toHaveBeenCalledExactlyOnceWith({ code: '23456789', telegramUser: '7', chatId: '7' }, 'k1');
  });

  it.each<[LinkOutcome, RegExp]>([
    ['invalid', /wrong, expired or used/],
    ['taken', /already linked to another/],
    ['unavailable', /Try again/],
  ])('answers %s', async (outcome, reply) => expect(await replyTo(message, 'k', apiAnswering(outcome))).toMatch(reply));

  it('answers unavailable when the api call throws, never the error', async () => {
    const reply = await replyTo(message, 'k', apiAnswering(new Error('connect ECONNREFUSED 10.0.0.2')));
    expect(reply).toMatch(/Try again/);
    expect(reply).not.toMatch(/ECONNREFUSED/);
  });

  it('answers any other text with only the link instruction and calls nothing', async () => {
    const api = apiAnswering('linked');
    expect(await replyTo({ ...message, text: '/portfolio' }, 'k', api)).toBe(LINK_INSTRUCTION);
    expect(api.link).not.toHaveBeenCalled();
  });
});
