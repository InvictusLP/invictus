import { describe, expect, it, vi } from 'vitest';
import { apiClient, deliveryClient } from './client.ts';

const TOKEN = 't'.repeat(40);
const request = { code: '23456789', telegramUser: '7', chatId: '7' };
const clientAnswering = (status: number) => {
  const send = vi.fn(async () => new Response(status === 204 ? null : '{"detail":"secret detail"}', { status }));
  return { send, api: apiClient({ origin: 'http://api:8081', token: TOKEN, timeoutMs: 1000, send }) };
};

describe('apiClient.link', () => {
  it('posts the redemption to the internal route with the credential and the key, without following redirects', async () => {
    const { send, api } = clientAnswering(204);
    expect(await api.link(request, 'telegram-update-9')).toBe('linked');
    const [url, init] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api:8081/v1/telegram/link');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', body: JSON.stringify(request) });
    expect(init.headers).toMatchObject({ authorization: `Bearer ${TOKEN}`, 'idempotency-key': 'telegram-update-9' });
  });

  it.each([
    [404, 'invalid'],
    [409, 'taken'],
    [401, 'unavailable'],
    [429, 'unavailable'],
    [500, 'unavailable'],
    [302, 'unavailable'],
  ])('maps %i to %s', async (status, outcome) => {
    expect(await clientAnswering(status).api.link(request, 'k')).toBe(outcome);
  });

  it('refuses a request the contract would refuse before it leaves', async () => {
    const { send, api } = clientAnswering(204);
    await expect(api.link({ ...request, code: 'not a code' }, 'k')).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it('lets a network failure reach the caller, which answers unavailable', async () => {
    const api = apiClient({
      origin: 'http://api:8081',
      token: TOKEN,
      timeoutMs: 1000,
      send: async () => {
        throw new TypeError('fetch failed');
      },
    });
    await expect(api.link(request, 'k')).rejects.toThrow('fetch failed');
  });
});

describe('deliveryClient', () => {
  const page = {
    items: [{ id: 'delivery-1', telegramUser: '7', kind: 'alert', text: 'hi', href: null, createdAt: 1_800_000_000 }],
    nextCursor: null,
  };
  const make = (send: typeof fetch) =>
    deliveryClient({ origin: 'http://api:8081', token: TOKEN, timeoutMs: 1000, send });

  it('pulls a page with the bearer, and parses it against the contract', async () => {
    const send = vi.fn(async () => new Response(JSON.stringify(page), { status: 200 }));
    expect(await make(send as never).pending(20)).toEqual(page.items);
    const [url, init] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api:8081/v1/telegram/deliveries?limit=20');
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', headers: { authorization: `Bearer ${TOKEN}` } });
  });

  it('fails a pull on a bad status or a page the contract refuses', async () => {
    await expect(make((async () => new Response('', { status: 500 })) as never).pending(20)).rejects.toThrow();
    await expect(
      make((async () => new Response(JSON.stringify({ items: [{ id: 'd1' }], nextCursor: null }))) as never).pending(
        20,
      ),
    ).rejects.toThrow();
  });

  it('acknowledges: 204 and an id already gone count, anything else does not', async () => {
    for (const [status, ok] of [
      [204, true],
      [404, true],
      [500, false],
    ] as const)
      expect(await make((async () => new Response(null, { status })) as never).ack('d/1')).toBe(ok);
    const send = vi.fn(async () => new Response(null, { status: 204 }));
    await make(send as never).ack('d/1');
    expect((send.mock.calls[0] as unknown as [string])[0]).toBe(
      `${'http://api:8081'}/v1/telegram/deliveries/${encodeURIComponent('d/1')}/ack`,
    );
    // The api asks every write for a key; the same delivery always gets the same one.
    expect((send.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toMatchObject({
      'idempotency-key': 'ack-d/1',
    });
  });
});

describe('apiClient.status', () => {
  const ask = (response: Response) =>
    apiClient({
      origin: 'http://api:8081',
      token: TOKEN,
      timeoutMs: 1000,
      send: (async () => response) as never,
    }).status('7');

  it('asks for the user with the bearer and returns the contract-checked counts', async () => {
    const send = vi.fn(async () => new Response('{"unreadAlerts":3,"activeRules":0}', { status: 200 }));
    const api = apiClient({ origin: 'http://api:8081', token: TOKEN, timeoutMs: 1000, send: send as never });
    expect(await api.status('7')).toEqual({ unreadAlerts: 3, activeRules: 0 });
    const [url, init] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api:8081/v1/telegram/status?telegramUser=7');
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', headers: { authorization: `Bearer ${TOKEN}` } });
  });

  it('maps 404 to unlinked, and any other status or malformed body to unavailable', async () => {
    expect(await ask(new Response('', { status: 404 }))).toBe('unlinked');
    expect(await ask(new Response('', { status: 503 }))).toBe('unavailable');
    expect(await ask(new Response('{"unreadAlerts":-1,"activeRules":0}', { status: 200 }))).toBe('unavailable');
  });
});
