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

function transportOf(answer: Parameters<typeof createFakeFetch>[0]) {
  const { fetch, calls } = createFakeFetch(answer);
  const transport = createTransport({
    spec: solana,
    endpoints: [{ id: 'solana-primary', tier: 'primary', url: 'https://rpc.example/primary' }],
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
    transaction: { message: { accountKeys: [POOL, PROGRAM] } },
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

  it('refuses a hash of another length', async () => {
    const { transport } = transportOf(() =>
      result({ blockhash: base58.encode(new Uint8Array(31).fill(7)), blockTime: 5 }),
    );
    await expect(getBlockHash(transport, 'live', 99, 'finalized')).rejects.toMatchObject({ kind: 'unavailable' });
  });
});
