import type { SolanaAccount } from '@invictus/chains';
import { describe, expect, it } from 'vitest';
import { defaultSolanaSettings, type SolanaSettings } from './settings.ts';
import { createAccountTail, type TailRead } from './tail.ts';

const acct = (...data: number[]): SolanaAccount => ({ owner: 'P', lamports: 1n, data: new Uint8Array(data) });
const keys = (n: number) => Array.from({ length: n }, (_, i) => `k${i}`);

function harness(overrides: Partial<SolanaSettings> = {}) {
  const settings = { ...defaultSolanaSettings, ...overrides };
  const world = new Map<string, SolanaAccount | null>();
  const calls: { n: number; minSlot: number | undefined }[] = [];
  let slot = 10;
  let fail = false;
  const read: TailRead = async (batch, minSlot) => {
    calls.push({ n: batch.length, minSlot });
    if (fail) throw new Error('down');
    return { slot: ++slot, accounts: batch.map((k) => world.get(k) ?? null) };
  };
  const tail = createAccountTail({ read, settings: () => settings });
  return { tail, world, calls, setFail: (v: boolean) => (fail = v) };
}

describe('account tail', () => {
  it('reads n keys in ceil(n/100) calls and reports each account once, then only changes', async () => {
    const h = harness();
    h.tail.watch(keys(250));
    h.world.set('k3', acct(1));
    const first = await h.tail.poll();
    expect(h.calls.map((c) => c.n)).toEqual([100, 100, 50]);
    expect(first.changed).toHaveLength(250);
    expect((await h.tail.poll()).changed).toHaveLength(0);
    h.world.set('k3', acct(2));
    const third = await h.tail.poll();
    expect(third.changed.map((c) => c.key)).toEqual(['k3']);
    expect(third.changed[0]?.account?.data).toEqual(new Uint8Array([2]));
  });

  it('reports a closed account as null and asks for no slot older than one it has seen', async () => {
    const h = harness();
    h.tail.watch(['k0']);
    h.world.set('k0', acct(1));
    await h.tail.poll();
    h.world.set('k0', null);
    const second = await h.tail.poll();
    expect(second.changed).toEqual([{ key: 'k0', slot: 12, account: null }]);
    expect(h.calls.map((c) => c.minSlot)).toEqual([undefined, 11]);
  });

  it('drops the pools past the cap, hottest first kept', () => {
    const h = harness({ maxTailed: 3, degradedMaxTailed: 2 });
    expect(h.tail.watch(keys(5))).toBe(2);
  });

  it('turns degraded after consecutive failures, follows fewer keys, and recovers on one success', async () => {
    const h = harness({ degradedAfter: 2, maxTailed: 4, degradedMaxTailed: 1 });
    h.tail.watch(keys(4));
    await h.tail.poll();
    h.setFail(true);
    const a = await h.tail.poll();
    expect(a.failure).toBeInstanceOf(Error);
    expect(a.state).toBe('live');
    expect((await h.tail.poll()).state).toBe('degraded');
    h.calls.length = 0;
    await h.tail.poll();
    expect(h.calls.map((c) => c.n)).toEqual([1]);
    h.setFail(false);
    const ok = await h.tail.poll();
    expect(ok.state).toBe('live');
    expect(h.tail.state()).toBe('live');
  });

  it.each([1, 3])('rejects a response of %i accounts for two keys without changing batch state', async (length) => {
    let malformed = false;
    const minSlots: (number | undefined)[] = [];
    const tail = createAccountTail({
      settings: () => ({ ...defaultSolanaSettings, degradedAfter: 2 }),
      read: async (_, minSlot) => {
        minSlots.push(minSlot);
        return malformed
          ? { slot: 20, accounts: Array.from({ length }, () => acct(2)) }
          : { slot: 10, accounts: [acct(1), acct(1)] };
      },
    });
    tail.watch(keys(2));
    await tail.poll();
    malformed = true;
    const rejected = await tail.poll();
    expect(rejected.failure).toBeInstanceOf(Error);
    expect(rejected.changed).toEqual([]);
    expect(rejected.slot).toBeUndefined();
    expect(rejected.state).toBe('live');
    expect((await tail.poll()).state).toBe('degraded');
    malformed = false;
    const recovered = await tail.poll();
    expect(recovered.failure).toBeUndefined();
    expect(recovered.changed).toEqual([]);
    expect(recovered.state).toBe('live');
    expect(minSlots).toEqual([undefined, 10, 10, 10]);
  });

  it('a failed batch does not hide the changes of another', async () => {
    const world = new Map<string, SolanaAccount | null>([['k100', acct(9)]]);
    let n = 0;
    const tail = createAccountTail({
      settings: () => defaultSolanaSettings,
      read: async (batch) => {
        if (n++ === 0) throw new Error('first batch fails');
        return { slot: 5, accounts: batch.map((k) => world.get(k) ?? null) };
      },
    });
    tail.watch(keys(101));
    const out = await tail.poll();
    expect(out.failure).toBeInstanceOf(Error);
    expect(out.changed.map((c) => c.key)).toEqual(['k100']);
  });
});
