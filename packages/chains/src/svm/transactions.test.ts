import { base58 } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { createFakeFetch, createManualClock, result, rpcError } from '../../tests/index.ts';
import { solana } from '../registry/solana.ts';
import { createTransport } from '../transport/index.ts';
import { defaultTransportSettings } from '../transport/settings.ts';
import { getBlockHash, getSignatures, getTransaction } from './transactions.ts';

const POOL = 'So11111111111111111111111111111111111111112';
const PROGRAM = 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo';
const LOADED = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const sig = (n: number) => base58.encode(new Uint8Array(64).fill(n));

function transportOf(answer: Parameters<typeof createFakeFetch>[0], fallback = false) {
  const { fetch, calls } = createFakeFetch(answer);
  const transport = createTransport({
    spec: solana,
    endpoints: [
      { id: 'solana-primary', tier: 'primary', url: 'https://rpc.example/primary' },
      ...(fallback
        ? [{ id: 'solana-secondary', tier: 'secondary' as const, url: 'https://rpc.example/secondary' }]
        : []),
    ],
    settings: defaultTransportSettings,
    clock: createManualClock(),
    fetch,
    log: { warn: () => {}, info: () => {} } as never,
  });
  return { transport, calls };
}

describe('getSignatures', () => {
  const row = (n: number, slot: number, err: unknown = null) => ({
    signature: sig(n),
    slot,
    blockTime: 1_700_000_000,
    err,
  });

  it('returns the rows newest first, with failed transactions marked, and sends the cursors', async () => {
    const { transport, calls } = transportOf(() =>
      result([row(3, 30), row(2, 30, { InstructionError: [0, 'x'] }), row(1, 20)]),
    );
    const out = await getSignatures(transport, 'live', POOL, {
      commitment: 'finalized',
      limit: 50,
      until: sig(9),
      minContextSlot: 100,
    });
    expect(out.map((r) => [r.signature, r.slot, r.failed])).toEqual([
      [sig(3), 30, false],
      [sig(2), 30, true],
      [sig(1), 20, false],
    ]);
    expect(calls[0]).toMatchObject({
      method: 'getSignaturesForAddress',
      params: [POOL, { commitment: 'finalized', limit: 50, until: sig(9), minContextSlot: 100 }],
    });
  });

  it('refuses a bad request before any call', async () => {
    const { transport, calls } = transportOf(() => result([]));
    await expect(getSignatures(transport, 'live', 'x', { commitment: 'finalized', limit: 10 })).rejects.toMatchObject({
      kind: 'request',
    });
    await expect(
      getSignatures(transport, 'live', POOL, { commitment: 'finalized', limit: 1001 }),
    ).rejects.toMatchObject({
      kind: 'request',
    });
    await expect(
      getSignatures(transport, 'live', POOL, { commitment: 'finalized', limit: 10, before: 'nope' }),
    ).rejects.toMatchObject({ kind: 'request' });
    expect(calls).toHaveLength(0);
  });

  it.each([false, true])('does not fault on context lag, with a fallback: %s', async (fallback) => {
    let lagging = true;
    const { fetch, calls } = createFakeFetch((call) =>
      lagging && call.url.endsWith('/primary')
        ? rpcError(-32016, 'Minimum context slot has not been reached')
        : result([]),
    );
    const transport = createTransport({
      spec: solana,
      endpoints: [
        { id: 'primary', tier: 'primary', url: 'https://rpc.example/primary' },
        ...(fallback ? [{ id: 'secondary', tier: 'secondary' as const, url: 'https://rpc.example/secondary' }] : []),
      ],
      settings: defaultTransportSettings,
      clock: createManualClock(),
      fetch,
      log: { warn: () => {} },
    });
    const options = { commitment: 'finalized' as const, limit: 10, minContextSlot: 100 };
    for (let i = 0; i <= defaultTransportSettings.failureThreshold; i += 1) {
      const read = getSignatures(transport, 'live', POOL, options);
      if (fallback) await expect(read).resolves.toEqual([]);
      else await expect(read).rejects.toMatchObject({ kind: 'unavailable' });
    }
    expect(transport.stats().primary).toMatchObject({
      calls: defaultTransportSettings.failureThreshold + 1,
      faults: 0,
    });
    expect(calls.map((call) => call.url)).toEqual(
      Array.from({ length: defaultTransportSettings.failureThreshold + 1 }, () =>
        fallback ? ['https://rpc.example/primary', 'https://rpc.example/secondary'] : ['https://rpc.example/primary'],
      ).flat(),
    );
    lagging = false;
    await expect(getSignatures(transport, 'live', POOL, options)).resolves.toEqual([]);
    expect(calls.at(-1)?.url).toBe('https://rpc.example/primary');
  });

  it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1])('refuses invalid minimum context slot %s', async (minContextSlot) => {
    const { transport, calls } = transportOf(() => result([]));
    await expect(
      getSignatures(transport, 'live', POOL, { commitment: 'finalized', limit: 10, minContextSlot }),
    ).rejects.toMatchObject({ kind: 'request' });
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['more rows than asked', [row(1, 3), row(2, 2)], 1],
    ['a repeated signature', [row(1, 3), row(1, 2)], 5],
    ['a slot that rises down the list', [row(1, 2), row(2, 3)], 5],
    ['a malformed signature', [{ ...row(1, 3), signature: 'short' }], 5],
  ])('refuses %s', async (_name, rows, limit) => {
    const { transport } = transportOf(() => result(rows));
    await expect(getSignatures(transport, 'live', POOL, { commitment: 'finalized', limit })).rejects.toMatchObject({
      kind: 'unavailable',
    });
  });
});

describe('getTransaction', () => {
  const data = new Uint8Array([1, 2, 3]);
  const answer = (over: Record<string, unknown> = {}) => ({
    slot: 77,
    blockTime: 1_700_000_001,
    transaction: { signatures: [sig(1)], message: { accountKeys: [POOL, PROGRAM] } },
    meta: {
      err: null,
      loadedAddresses: { writable: [LOADED], readonly: [] },
      innerInstructions: [
        {
          index: 0,
          instructions: [
            { programIdIndex: 1, data: base58.encode(data) },
            { programIdIndex: 2, data: base58.encode(data) },
          ],
        },
      ],
      logMessages: ['Program log: hi'],
      ...over,
    },
  });

  it('resolves program indexes through the loaded addresses and decodes the data', async () => {
    const { transport, calls } = transportOf(() => result(answer()));
    const out = await getTransaction(transport, 'live', sig(1), 'finalized');
    expect(out).toEqual({
      slot: 77,
      blockTime: 1_700_000_001,
      failed: false,
      logs: ['Program log: hi'],
      inner: [
        { program: PROGRAM, data },
        { program: LOADED, data },
      ],
    });
    expect(calls[0]?.params).toEqual([
      sig(1),
      { commitment: 'finalized', encoding: 'json', maxSupportedTransactionVersion: 1 },
    ]);
  });

  it.each([{ signatures: undefined }, { signatures: [] }, { signatures: [sig(2), sig(1)] }])(
    'fails over when the returned transaction identifier is missing or wrong',
    async ({ signatures }) => {
      const good = answer();
      const wrong = { ...good, transaction: { ...good.transaction, signatures } };
      const { transport, calls } = transportOf((call) => result(call.url.endsWith('/primary') ? wrong : good), true);
      await expect(getTransaction(transport, 'live', sig(1), 'finalized')).resolves.toMatchObject({ slot: 77 });
      expect(calls.map(({ url }) => url)).toEqual(['https://rpc.example/primary', 'https://rpc.example/secondary']);
      expect(transport.stats()['solana-primary']?.invalid).toBe(1);
    },
  );

  it.each([
    { slot: 78, failed: false },
    { slot: 77, failed: true },
  ])('fails over when the returned transaction conflicts with the signature page', async (page) => {
    const wrong = answer();
    const good = { ...answer(page.failed ? { err: { InstructionError: [0, 'x'] } } : {}), slot: page.slot };
    const { transport, calls } = transportOf((call) => result(call.url.endsWith('/primary') ? wrong : good), true);
    await expect(getTransaction(transport, 'live', sig(1), 'finalized', 'both', page)).resolves.toMatchObject(page);
    expect(calls.map(({ url }) => url)).toEqual(['https://rpc.example/primary', 'https://rpc.example/secondary']);
  });

  it('returns an availability error when every endpoint returns the wrong transaction', async () => {
    const wrong = { ...answer(), transaction: { ...answer().transaction, signatures: [sig(2)] } };
    const { transport, calls } = transportOf(() => result(wrong), true);
    await expect(getTransaction(transport, 'live', sig(1), 'finalized')).rejects.toMatchObject({ kind: 'unavailable' });
    expect(calls).toHaveLength(2);
  });

  it('returns null for a transaction the node does not have and marks a failed one', async () => {
    expect(await getTransaction(transportOf(() => result(null)).transport, 'live', sig(1), 'finalized')).toBeNull();
    const failed = await getTransaction(
      transportOf(() => result(answer({ err: { InstructionError: [0, 'x'] } }))).transport,
      'live',
      sig(1),
      'finalized',
    );
    expect(failed?.failed).toBe(true);
  });

  it('accepts long log lines within the runtime byte budget', async () => {
    const logs = [`Program log: ${'x'.repeat(9000)}`];
    const { transport } = transportOf(() => result(answer({ logMessages: logs })));
    expect((await getTransaction(transport, 'live', sig(1), 'finalized'))?.logs).toEqual(logs);
  });

  it.each(['x'.repeat(10_001), 'é'.repeat(5001)])('refuses a line over the byte budget', async (line) => {
    const { transport } = transportOf(() => result(answer({ logMessages: [line] })));
    await expect(getTransaction(transport, 'live', sig(1), 'finalized')).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it.each(['logs', 'inner'] as const)('fails over when required %s are null or omitted', async (required) => {
    for (const missing of [null, undefined]) {
      const field = required === 'logs' ? 'logMessages' : 'innerInstructions';
      const incomplete = answer({ [field]: missing });
      if (missing === undefined) Reflect.deleteProperty(incomplete.meta, field);
      const { transport, calls } = transportOf(
        (call) => result(call.url.endsWith('/primary') ? incomplete : answer()),
        true,
      );
      expect(await getTransaction(transport, 'live', sig(1), 'finalized', required)).not.toBeNull();
      expect(calls).toHaveLength(2);
    }
  });

  it('fails over when the requested program logs are truncated', async () => {
    const truncated = answer({ logMessages: ['Log truncated'] });
    const { transport, calls } = transportOf(
      (call) => result(call.url.endsWith('/primary') ? truncated : answer()),
      true,
    );

    expect((await getTransaction(transport, 'live', sig(1), 'finalized', 'logs'))?.logs).toEqual(['Program log: hi']);
    expect(calls.map(({ url }) => url)).toEqual(['https://rpc.example/primary', 'https://rpc.example/secondary']);
  });

  it('refuses truncated logs when there is no fallback but can still read inner instructions', async () => {
    const { transport, calls } = transportOf(() => result(answer({ logMessages: ['Log truncated'] })));

    await expect(getTransaction(transport, 'live', sig(1), 'finalized', 'logs')).rejects.toMatchObject({
      kind: 'unavailable',
    });
    expect(await getTransaction(transport, 'live', sig(1), 'finalized', 'inner')).toMatchObject({
      inner: expect.any(Array),
    });
    expect(calls).toHaveLength(2);
  });

  it.each(['logs', 'inner'] as const)('allows missing unused data and recorded empty %s', async (required) => {
    const meta =
      required === 'logs' ? { logMessages: [], innerInstructions: null } : { logMessages: null, innerInstructions: [] };
    const { transport, calls } = transportOf(() => result(answer(meta)));
    const tx = await getTransaction(transport, 'live', sig(1), 'finalized', required);
    expect(tx?.logs).toEqual(meta.logMessages);
    expect(tx?.inner).toEqual(meta.innerInstructions);
    expect(calls).toHaveLength(1);
  });

  it.each([null, undefined])('preserves absent metadata for failed transactions (%s)', async (missing) => {
    const { transport } = transportOf(() =>
      result(
        answer({
          err: { InstructionError: [0, 'x'] },
          logMessages: missing,
          innerInstructions: missing,
        }),
      ),
    );
    expect(await getTransaction(transport, 'live', sig(1), 'finalized')).toMatchObject({
      failed: true,
      logs: null,
      inner: null,
    });
  });

  it('refuses a program index past the keys, data that is not base58 and a malformed signature', async () => {
    const past = answer({ innerInstructions: [{ instructions: [{ programIdIndex: 9, data: '' }] }] });
    await expect(
      getTransaction(transportOf(() => result(past)).transport, 'live', sig(1), 'finalized'),
    ).rejects.toMatchObject({
      kind: 'unavailable',
    });
    const text = answer({ innerInstructions: [{ instructions: [{ programIdIndex: 1, data: '0OIl' }] }] });
    await expect(
      getTransaction(transportOf(() => result(text)).transport, 'live', sig(1), 'finalized'),
    ).rejects.toMatchObject({
      kind: 'unavailable',
    });
    await expect(
      getTransaction(transportOf(() => result(null)).transport, 'live', 'x', 'finalized'),
    ).rejects.toMatchObject({
      kind: 'request',
    });
  });
});

describe('getBlockHash', () => {
  it('returns the 32-byte hash and time without asking for transactions', async () => {
    const hash = new Uint8Array(32).fill(7);
    const { transport, calls } = transportOf(() => result({ blockhash: base58.encode(hash), blockTime: 5 }));
    expect(await getBlockHash(transport, 'live', 99, 'finalized')).toEqual({ hash, blockTime: 5 });
    expect(calls[0]?.params).toEqual([
      99,
      { commitment: 'finalized', transactionDetails: 'none', rewards: false, maxSupportedTransactionVersion: 1 },
    ]);
  });

  it.each([-32007, -32009])('returns null for confirmed skips (%s) without opening the logs breaker', async (code) => {
    const { transport, calls } = transportOf((call) =>
      call.method === 'getBlock' ? rpcError(code, 'Slot 99 was skipped') : result([]),
    );
    const count = defaultTransportSettings.failureThreshold + 1;
    for (let i = 0; i < count; i += 1) expect(await getBlockHash(transport, 'live', 99, 'finalized')).toBeNull();
    expect(await getSignatures(transport, 'live', POOL, { commitment: 'finalized', limit: 1 })).toEqual([]);
    expect(calls).toHaveLength(count + 1);
    expect(transport.stats()['solana-primary']?.faults).toBe(0);
  });

  it.each([
    [-32007, 'Slot 99 was skipped, or missing due to ledger jump to recent snapshot'],
    [-32009, 'Slot 99 was skipped, or missing in long-term storage'],
    [-32009, 'Slot 99 is missing in long-term storage'],
    [-32007, 'Slot 98 was skipped'],
    [-32000, 'Slot 99 was skipped'],
  ])('fails over for unconfirmed skips (%s, %s)', async (code, message) => {
    const hash = new Uint8Array(32).fill(7);
    const { transport, calls } = transportOf(
      (call) =>
        call.url.endsWith('/primary')
          ? rpcError(code, message)
          : result({ blockhash: base58.encode(hash), blockTime: 5 }),
      true,
    );
    expect(await getBlockHash(transport, 'live', 99, 'finalized')).toEqual({ hash, blockTime: 5 });
    expect(calls).toHaveLength(2);
  });

  it('refuses a hash of another length', async () => {
    const { transport } = transportOf(() =>
      result({ blockhash: base58.encode(new Uint8Array(31).fill(7)), blockTime: 5 }),
    );
    await expect(getBlockHash(transport, 'live', 99, 'finalized')).rejects.toMatchObject({ kind: 'unavailable' });
  });
});
