import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFakeFetch, createManualClock, result, rpcError } from '../../tests/index.ts';
import { ChainError } from '../errors.ts';
import { ethereum } from '../registry/ethereum.ts';
import type { EndpointConfig } from './endpoint.ts';
import { createTransport } from './index.ts';
import { defaultTransportSettings } from './settings.ts';

const URL_A = 'https://a.example.test/v2/secret-key-a';
const URL_B = 'https://b.example.test/v2/secret-key-b';
const URL_C = 'https://c.example.test/v2/secret-key-c';
const primary: EndpointConfig = { id: 'a-primary', tier: 'primary', url: URL_A };
const secondary: EndpointConfig = { id: 'b-secondary', tier: 'secondary', url: URL_B };
const free: EndpointConfig = { id: 'c-free', tier: 'free', url: URL_C };

afterEach(() => vi.useRealTimers());

/** The manual clock the transport reads, which also sets the system time the breaker library reads. */
function syncedClock() {
  const manual = createManualClock();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(manual.now());
  return {
    now: manual.now,
    advance: (ms: number) => {
      manual.advance(ms);
      vi.setSystemTime(manual.now());
    },
  };
}

function setup(
  endpoints: readonly EndpointConfig[],
  answer: Parameters<typeof createFakeFetch>[0],
  settings = defaultTransportSettings,
) {
  const clock = syncedClock();
  const logs: string[] = [];
  const log = {
    warn: (fields: Record<string, unknown>, message: string) => void logs.push(JSON.stringify({ fields, message })),
  };
  const { fetch, calls } = createFakeFetch(answer);
  const transport = createTransport({ spec: ethereum, endpoints, settings, clock, fetch, log });
  const head = (validate?: (r: unknown) => void) =>
    transport.call({
      channel: 'live',
      methodClass: 'head',
      method: 'eth_blockNumber',
      params: [],
      ...(validate && { validate }),
    });
  return { transport, clock, calls, logs, head };
}

const urlsIn = (text: string) => [URL_A, URL_B, URL_C, 'example.test', 'secret-key'].filter((u) => text.includes(u));

describe('transport', () => {
  it('never follows a redirect: every call asks fetch to refuse one', async () => {
    const { calls, head } = setup([primary, secondary], () => result('0x1'));
    await head();
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((call) => call.redirect === 'error')).toBe(true);
  });

  it('answers from the first endpoint and does not touch the lower tiers', async () => {
    const { head, calls } = setup([secondary, primary], () => result('0x10'));
    expect(await head()).toBe('0x10');
    expect(calls.map((c) => c.url)).toEqual([URL_A]);
  });

  it('honours Retry-After on a 429: the endpoint is skipped until the wait is over', async () => {
    const { head, calls, clock } = setup([primary, secondary], (c) =>
      c.url === URL_A ? { status: 429, headers: { 'retry-after': '30' } } : result('0x2'),
    );
    expect(await head()).toBe('0x2');
    expect(await head()).toBe('0x2');
    expect(calls.filter((c) => c.url === URL_A)).toHaveLength(1);
    clock.advance(29_999);
    await head();
    expect(calls.filter((c) => c.url === URL_A)).toHaveLength(1);
    clock.advance(1);
    await head();
    expect(calls.filter((c) => c.url === URL_A)).toHaveLength(2);
  });

  it.each([401, 402, 403])('disables an endpoint for the configured time after a %i', async (status) => {
    const { head, calls, clock, transport } = setup([primary, secondary], (c) =>
      c.url === URL_A ? { status } : result('0x3'),
    );
    await head();
    await head();
    expect(calls.filter((c) => c.url === URL_A)).toHaveLength(1);
    expect(transport.stats()['a-primary']?.disabled).toBe(1);
    clock.advance(defaultTransportSettings.disableMs);
    await head();
    expect(calls.filter((c) => c.url === URL_A)).toHaveLength(2);
  });

  it('recovers after a fatal answer to a half-open trial call', async () => {
    let status = 500;
    const { head, calls, clock } = setup([primary], () => (status === 200 ? result('0xa') : { status }));
    for (let i = 0; i < defaultTransportSettings.failureThreshold; i += 1) await head().catch(() => {});
    clock.advance(defaultTransportSettings.openMs);
    status = 403;
    await head().catch(() => {});
    clock.advance(defaultTransportSettings.disableMs);
    status = 200;
    const before = calls.length;
    expect(await head()).toBe('0xa');
    expect(calls.length).toBe(before + 1);
  });

  it.each([403, 429])(
    'does not send a call that waited behind a half-open trial the trial shut with %i',
    async (status) => {
      let down = true;
      const { head, calls, clock } = setup([primary], () => (down ? { status: 500 } : { status }));
      for (let i = 0; i < defaultTransportSettings.failureThreshold; i += 1) await head().catch(() => {});
      clock.advance(defaultTransportSettings.openMs);
      down = false;
      const before = calls.length;
      const settled = await Promise.allSettled([head(), head()]);
      expect(settled.every((result) => result.status === 'rejected')).toBe(true);
      // Only the trial call reached the endpoint; the one that waited behind it found the endpoint shut.
      expect(calls.length).toBe(before + 1);
    },
  );

  it('disables an endpoint whose error text says the quota is spent', async () => {
    const { head, calls } = setup([primary, secondary], (c) =>
      c.url === URL_A ? rpcError(-32005, 'Monthly quota exhausted') : result('0x4'),
    );
    await head();
    await head();
    expect(calls.filter((c) => c.url === URL_A)).toHaveLength(1);
  });

  it('refuses an answer that fails validation, counts it and asks the next endpoint', async () => {
    const { head, transport } = setup([primary, secondary], (c) => result(c.url === URL_A ? 'foreign' : 'ok'));
    const validate = (r: unknown) => {
      if (r === 'foreign') throw new ChainError('invalid', 'block hash differs from the header');
    };
    expect(await head(validate)).toBe('ok');
    expect(transport.stats()['a-primary']?.invalid).toBe(1);
  });

  it('opens the breaker after consecutive faults and fails back by a trial call', async () => {
    let down = true;
    const { head, calls, clock } = setup([primary, secondary], (c) =>
      c.url === URL_A && down ? { status: 500 } : result('0x5'),
    );
    for (let i = 0; i < defaultTransportSettings.failureThreshold; i += 1) await head();
    const before = calls.filter((c) => c.url === URL_A).length;
    await head();
    expect(calls.filter((c) => c.url === URL_A)).toHaveLength(before);
    down = false;
    clock.advance(defaultTransportSettings.openMs);
    await head();
    await head();
    expect(calls.filter((c) => c.url === URL_A)).toHaveLength(before + 2);
  });

  it("treats a revert reason that reads like a fatal answer as the caller's", async () => {
    const { head, calls, transport } = setup([primary, secondary], () =>
      rpcError(3, 'execution reverted: Unauthorized'),
    );
    await expect(head()).rejects.toMatchObject({ kind: 'request' });
    expect(calls).toHaveLength(1);
    expect(transport.stats()['a-primary']?.disabled).toBe(0);
  });

  it('fails over on a node-side error such as a missing header', async () => {
    const { head } = setup([primary, secondary], (c) =>
      c.url === URL_A ? rpcError(-32000, 'header not found') : result('0x9'),
    );
    expect(await head()).toBe('0x9');
  });

  it('opens the breaker on repeated invalid answers', async () => {
    const { head, calls } = setup([primary, secondary], (c) => result(c.url === URL_A ? 'bad' : 'ok'));
    const validate = (r: unknown) => {
      if (r === 'bad') throw new ChainError('invalid', 'refused');
    };
    for (let i = 0; i < defaultTransportSettings.failureThreshold + 2; i += 1) await head(validate);
    expect(calls.filter((c) => c.url === URL_A)).toHaveLength(defaultTransportSettings.failureThreshold);
  });

  it('does not retry a request fault elsewhere', async () => {
    const { head, calls } = setup([primary, secondary], () => rpcError(3, 'execution reverted'));
    await expect(head()).rejects.toMatchObject({ kind: 'request' });
    expect(calls).toHaveLength(1);
  });

  it('says which endpoint failed and how when none can serve', async () => {
    const { head } = setup([primary, secondary, free], (c) =>
      c.url === URL_A
        ? { status: 429, headers: { 'retry-after': '5' } }
        : c.url === URL_B
          ? { status: 500 }
          : rpcError(-32701, 'specify an address'),
    );
    const error = await head().catch((e: ChainError) => e);
    expect(error).toMatchObject({ kind: 'unavailable' });
    expect((error as Error).message).toContain('a-primary: rate, b-secondary: provider, c-free: provider');
    expect(urlsIn((error as Error).message)).toEqual([]);
  });

  it('stops reading an answer at the size cap and says so', async () => {
    const settings = { ...defaultTransportSettings, maxResponseBytes: 1024 };
    const big = result('x'.repeat(5000));
    const { head, calls } = setup([primary], () => big, settings);
    await expect(head()).rejects.toMatchObject({ kind: 'unavailable' });
    expect(calls).toHaveLength(1);
  });

  it("treats an over-cap state answer as the request's fault", async () => {
    const settings = { ...defaultTransportSettings, maxResponseBytes: 1024 };
    const { transport } = setup([primary, secondary], () => result('x'.repeat(5000)), settings);
    await expect(
      transport.call({ channel: 'live', methodClass: 'state', method: 'eth_call', params: [] }),
    ).rejects.toMatchObject({ kind: 'request' });
  });

  it('names a missing method class apart from missing endpoints', async () => {
    const onlyHead: EndpointConfig = { ...primary, classes: ['head'] };
    const { transport } = setup([onlyHead], () => result('0x1'));
    await expect(
      transport.call({ channel: 'live', methodClass: 'logs', method: 'eth_getLogs', params: [] }),
    ).rejects.toThrow('no endpoint on this channel serves logs');
  });

  it('keeps backfill off the free tier', async () => {
    const { transport, calls } = setup([free], () => result('0x6'));
    await expect(
      transport.call({ channel: 'backfill', methodClass: 'logs', method: 'eth_getLogs', params: [] }),
    ).rejects.toMatchObject({ kind: 'unavailable' });
    expect(calls).toHaveLength(0);
  });

  it('refuses a call past the channel queue', async () => {
    const settings = { ...defaultTransportSettings, live: { concurrency: 1, queue: 1 } };
    const release: Array<() => void> = [];
    const { head } = setup([primary], () => new Promise((r) => release.push(() => r(result('0x7')))), settings);
    const first = head();
    const second = head();
    await expect(head()).rejects.toMatchObject({ kind: 'saturated' });
    await Promise.resolve();
    release.shift()?.();
    await first;
    await Promise.resolve();
    release.shift()?.();
    await second;
  });

  it('puts no endpoint URL in any log line or error message', async () => {
    const failures = [
      { status: 429, headers: { 'retry-after': '1' } },
      { status: 403 },
      { status: 500 },
      { status: 200, body: 'not json' },
      rpcError(-32000, `see ${URL_A}`),
    ];
    const seen: string[] = [];
    for (const failure of failures) {
      const { head, logs, transport } = setup([primary, secondary, free], (c) =>
        c.url === URL_C ? result('0x8') : failure,
      );
      try {
        await head((r) => {
          if (r === 'never') throw new ChainError('invalid', 'x');
        });
      } catch (error) {
        seen.push(String((error as Error).message));
      }
      seen.push(...logs, JSON.stringify(transport.stats()));
    }
    const { fetch } = createFakeFetch(() => {
      throw new Error(`connect ECONNREFUSED ${URL_A}`);
    });
    const down = createTransport({
      spec: ethereum,
      endpoints: [primary],
      settings: defaultTransportSettings,
      clock: createManualClock(),
      fetch,
      log: { warn: (f, m) => void seen.push(JSON.stringify({ f, m })) },
    });
    const error = await down
      .call({ channel: 'live', methodClass: 'head', method: 'eth_blockNumber', params: [] })
      .catch((e: Error) => e);
    seen.push(String((error as Error).message), String((error as Error).stack));
    expect(urlsIn(seen.join('\n'))).toEqual([]);
  });
});
