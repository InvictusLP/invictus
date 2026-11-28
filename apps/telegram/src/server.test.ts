import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from './server.ts';
import { secretMatches } from './webhook/secret.ts';

const SECRET = 's'.repeat(40);
const headers = { 'x-telegram-bot-api-secret-token': SECRET, 'content-type': 'application/json' };
const body = { update_id: 9, message: { from: { id: 7 }, chat: { id: 7, type: 'private' }, text: '/start 23456789' } };

const link = vi.fn(async () => 'linked' as const);
const app = buildServer({ webhookSecret: SECRET, api: { link, status: vi.fn(async () => 'unlinked' as const) } });
afterEach(() => link.mockClear());

describe('webhook', () => {
  it('replies with a sendMessage call and keys the redemption by the update id', async () => {
    const res = await app.inject({ method: 'POST', url: '/telegram/webhook', headers, payload: body });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ method: 'sendMessage', chat_id: '7' });
    expect(link).toHaveBeenCalledExactlyOnceWith(
      { code: '23456789', telegramUser: '7', chatId: '7' },
      'telegram-update-9',
    );
  });

  it.each([
    ['no secret', { 'content-type': 'application/json' }],
    ['a wrong secret', { ...headers, 'x-telegram-bot-api-secret-token': 'x'.repeat(40) }],
  ])('answers 401 to %s, before the body is parsed', async (_name, h) => {
    // A malformed body would be 400 if it were parsed first.
    const res = await app.inject({ method: 'POST', url: '/telegram/webhook', headers: h, payload: '{not json' });
    expect(res.statusCode).toBe(401);
    expect(link).not.toHaveBeenCalled();
  });

  it('answers 200 with no reply to an update it does not read', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/telegram/webhook',
      headers,
      payload: { update_id: 10, edited_message: {} },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('');
    expect(link).not.toHaveBeenCalled();
  });

  it('refuses a body over the limit', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/telegram/webhook',
      headers,
      payload: { update_id: 1, pad: 'x'.repeat(70_000) },
    });
    expect(res.statusCode).toBe(413);
  });
});

describe('livez', () => {
  it('answers 200 without the secret and does not reach the api', async () => {
    const res = await app.inject({ method: 'GET', url: '/livez' });
    expect(res.statusCode).toBe(200);
    expect(link).not.toHaveBeenCalled();
  });
});

describe('secretMatches', () => {
  it.each([
    [SECRET, true],
    ['x'.repeat(40), false],
    ['', false],
    [undefined, false],
    [[SECRET, SECRET], false],
  ])('%j -> %s', (header, ok) => expect(secretMatches(header, SECRET)).toBe(ok));
});
