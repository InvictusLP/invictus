import { base58 } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { createFakeFetch, createManualClock, result, rpcError } from '../../tests/index.ts';
import { solana } from '../registry/solana.ts';
import { createTransport } from '../transport/index.ts';
import { defaultTransportSettings } from '../transport/settings.ts';
import { getAccounts } from './accounts.ts';
import { simulateAccounts } from './simulate.ts';
import { readSlot } from './slot.ts';

const KEY_A = '11111111111111111111111111111111';
const KEY_B = 'So11111111111111111111111111111111111111112';
const account = (data: Buffer) => ({
  owner: KEY_A,
  lamports: 2_039_280,
  data: [data.toString('base64'), 'base64'],
  executable: false,
});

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

describe('readSlot', () => {
  it('asks getSlot at the commitment and returns the number', async () => {
    const { transport, calls } = transportOf(() => result(412_345_678));
    await expect(readSlot(transport, 'live', 'confirmed')).resolves.toBe(412_345_678);
    expect(calls[0]).toMatchObject({ method: 'getSlot', params: [{ commitment: 'confirmed' }] });
  });
  it.each([
    ['text', 'x'],
    ['a fraction', 1.5],
    ['negative', -1],
    ['null', null],
  ])('refuses %s', async (_n, answer) => {
    const { transport } = transportOf(() => result(answer));
    await expect(readSlot(transport, 'live', 'finalized')).rejects.toMatchObject({ kind: 'unavailable' });
  });
});

describe('getAccounts', () => {
  it('returns bytes, base-unit lamports and null for a missing account, all at one slot', async () => {
    const { transport, calls } = transportOf(() =>
      result({ context: { slot: 100 }, value: [account(Buffer.from([1, 2, 3])), null] }),
    );
    const out = await getAccounts(transport, 'live', [KEY_A, KEY_B], { commitment: 'confirmed', minSlot: 90 });
    expect(out.slot).toBe(100);
    expect(out.accounts[0]).toEqual({ owner: KEY_A, lamports: 2_039_280n, data: new Uint8Array([1, 2, 3]) });
    expect(out.accounts[1]).toBeNull();
    expect(calls[0]?.params).toEqual([
      [KEY_A, KEY_B],
      { commitment: 'confirmed', encoding: 'base64', minContextSlot: 90 },
    ]);
  });
  it.each([KEY_A, KEY_B, 'z'.repeat(43)])('accepts a 32-byte owner %s', async (owner) => {
    const { transport } = transportOf(() =>
      result({ context: { slot: 100 }, value: [{ ...account(Buffer.alloc(1)), owner }] }),
    );
    const out = await getAccounts(transport, 'live', [KEY_A], { commitment: 'confirmed' });
    expect(out.accounts[0]?.owner).toBe(owner);
  });
  it.each([
    ['fewer than 32 bytes', base58.encode(new Uint8Array(31).fill(255))],
    ['33 leading zero bytes', '1'.repeat(33)],
    ['more than 32 bytes', 'z'.repeat(44)],
    ['an invalid alphabet', '0'.repeat(32)],
  ])('tries the next endpoint when the owner has %s', async (_name, owner) => {
    const primary = 'https://rpc.example/primary';
    const secondary = 'https://rpc.example/secondary';
    const { fetch, calls } = createFakeFetch(({ url }) =>
      result({
        context: { slot: 100 },
        value: [{ ...account(Buffer.alloc(1)), owner: url === primary ? owner : KEY_B }],
      }),
    );
    const transport = createTransport({
      spec: solana,
      endpoints: [
        { id: 'solana-primary', tier: 'primary', url: primary },
        { id: 'solana-secondary', tier: 'secondary', url: secondary },
      ],
      settings: defaultTransportSettings,
      clock: createManualClock(),
      fetch,
      log: { warn: () => {}, info: () => {} } as never,
    });
    const out = await getAccounts(transport, 'live', [KEY_A], { commitment: 'confirmed' });
    expect(out.accounts[0]?.owner).toBe(KEY_B);
    expect(calls.map((call) => call.url)).toEqual([primary, secondary]);
  });
  it.each([
    ['a slot older than asked', { context: { slot: 80 }, value: [null, null] }],
    ['another number of keys', { context: { slot: 100 }, value: [null] }],
    [
      'a balance past 2^53',
      { context: { slot: 100 }, value: [{ ...account(Buffer.alloc(1)), lamports: 2 ** 60 }, null] },
    ],
    [
      'another encoding',
      { context: { slot: 100 }, value: [{ ...account(Buffer.alloc(1)), data: ['AA', 'base58'] }, null] },
    ],
    ['no context', { value: [null, null] }],
  ])('refuses %s', async (_n, answer) => {
    const { transport } = transportOf(() => result(answer));
    await expect(
      getAccounts(transport, 'live', [KEY_A, KEY_B], { commitment: 'confirmed', minSlot: 90 }),
    ).rejects.toMatchObject({
      kind: 'unavailable',
    });
  });
  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    'refuses invalid minSlot %s before any call',
    async (minSlot) => {
      const { transport, calls } = transportOf(() => result(null));
      await expect(getAccounts(transport, 'live', [KEY_A], { commitment: 'confirmed', minSlot })).rejects.toMatchObject(
        { kind: 'request' },
      );
      expect(calls).toHaveLength(0);
    },
  );
  it.each([undefined, 0, Number.MAX_SAFE_INTEGER])('preserves request parameters for minSlot %s', async (minSlot) => {
    const slot = minSlot ?? 100;
    const { transport, calls } = transportOf(() => result({ context: { slot }, value: [null] }));
    await expect(
      getAccounts(transport, 'live', [KEY_A], {
        commitment: 'confirmed',
        ...(minSlot !== undefined && { minSlot }),
      }),
    ).resolves.toEqual({
      slot,
      accounts: [null],
    });
    expect(calls[0]?.params).toEqual([
      [KEY_A],
      { commitment: 'confirmed', encoding: 'base64', ...(minSlot !== undefined && { minContextSlot: minSlot }) },
    ]);
  });
  it('refuses a malformed key or too many keys before any call', async () => {
    const { transport, calls } = transportOf(() => result(null));
    await expect(getAccounts(transport, 'live', ['0xabc'], { commitment: 'confirmed' })).rejects.toMatchObject({
      kind: 'request',
    });
    await expect(
      getAccounts(transport, 'live', Array(101).fill(KEY_A), { commitment: 'confirmed' }),
    ).rejects.toMatchObject({ kind: 'request' });
    await expect(getAccounts(transport, 'live', [], { commitment: 'confirmed' })).rejects.toMatchObject({
      kind: 'request',
    });
    expect(calls).toHaveLength(0);
  });
  it('does not retry a request fault on another endpoint', async () => {
    const { transport } = transportOf(() => rpcError(-32602, 'bad params'));
    await expect(getAccounts(transport, 'live', [KEY_A], { commitment: 'confirmed' })).rejects.toMatchObject({
      kind: 'request',
    });
  });
});

describe('simulateAccounts', () => {
  const wire = new Uint8Array([1, 2, 3]);
  const ok = (accounts: unknown) => result({ context: { slot: 9 }, value: { err: null, accounts } });

  it('asks simulateTransaction for the accounts and returns them after the run', async () => {
    const { transport, calls } = transportOf(() => ok([account(Buffer.from([7])), null]));
    const out = await simulateAccounts(transport, 'live', wire, [KEY_A, KEY_B], { commitment: 'confirmed' });
    expect(out).toMatchObject({ slot: 9, failed: false });
    expect(out.accounts[0]).toMatchObject({ lamports: 2_039_280n });
    expect(out.accounts[1]).toBeNull();
    expect(calls[0]).toMatchObject({
      method: 'simulateTransaction',
      params: [
        'AQID',
        {
          sigVerify: false,
          replaceRecentBlockhash: true,
          accounts: { addresses: [KEY_A, KEY_B] },
        },
      ],
    });
  });

  it('reports a failed run without accounts, and refuses an answer for another number of keys or a bad request', async () => {
    const failed = transportOf(() =>
      result({ context: { slot: 9 }, value: { err: { InstructionError: [0, 'x'] }, accounts: null } }),
    );
    await expect(
      simulateAccounts(failed.transport, 'live', wire, [KEY_A], { commitment: 'confirmed' }),
    ).resolves.toEqual({
      slot: 9,
      failed: true,
      accounts: [],
    });
    const short = transportOf(() => ok([null]));
    await expect(
      simulateAccounts(short.transport, 'live', wire, [KEY_A, KEY_B], { commitment: 'confirmed' }),
    ).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(
      simulateAccounts(short.transport, 'live', new Uint8Array(), [KEY_A], { commitment: 'confirmed' }),
    ).rejects.toMatchObject({ kind: 'request' });
    await expect(
      simulateAccounts(short.transport, 'live', wire, ['bad'], { commitment: 'confirmed' }),
    ).rejects.toMatchObject({ kind: 'request' });
  });
});
