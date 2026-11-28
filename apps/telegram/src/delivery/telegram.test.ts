import { describe, expect, it, vi } from 'vitest';
import { telegramSender } from './telegram.ts';

const TOKEN = `${'1'.repeat(9)}:${'x'.repeat(35)}`;
const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const sender = (send: typeof fetch) => telegramSender({ token: TOKEN, timeoutMs: 1000, send });

describe('telegramSender', () => {
  it('posts sendMessage to the fixed origin with the chat and text, refusing redirects', async () => {
    const send = vi.fn(async () => reply(200));
    expect(await sender(send as never)('7', 'hello')).toEqual({ kind: 'sent' });
    const [url, init] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    expect(init.redirect).toBe('error');
    expect(JSON.parse(init.body as string)).toMatchObject({ chat_id: '7', text: 'hello' });
  });

  it.each([403, 400])('drops a message for a chat that answers %i', async (status) => {
    expect(await sender((async () => reply(status)) as never)('7', 'x')).toEqual({ kind: 'dropped' });
  });

  it('waits as long as a 429 says, capped, and a default without it', async () => {
    expect(await sender((async () => reply(429, { parameters: { retry_after: 12 } })) as never)('7', 'x')).toEqual({
      kind: 'retry',
      afterMs: 12_000,
    });
    expect(await sender((async () => reply(429, { parameters: { retry_after: 99_999 } })) as never)('7', 'x')).toEqual({
      kind: 'retry',
      afterMs: 300_000,
    });
    expect(await sender((async () => reply(429, 'nope')) as never)('7', 'x')).toEqual({
      kind: 'retry',
      afterMs: 30_000,
    });
  });

  it('retries on a server error and on a network failure, and the outcome never holds the token', async () => {
    const down = await sender((async () => reply(502)) as never)('7', 'x');
    const broken = await sender((async () => {
      throw new TypeError(`fetch failed for ${TOKEN}`);
    }) as never)('7', 'x');
    for (const outcome of [down, broken]) {
      expect(outcome.kind).toBe('retry');
      expect(JSON.stringify(outcome)).not.toContain(TOKEN);
    }
  });
});
