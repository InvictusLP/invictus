import { describe, expect, it, vi } from 'vitest';
import { apiClient } from './client.ts';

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
