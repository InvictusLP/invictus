import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type FeeEvent, referralShares } from './shares.ts';

const plain = (shares: ReturnType<typeof referralShares>) =>
  [...shares].map(([who, byToken]) => [who, [...byToken].sort()] as const).sort();

const chain = new Map([
  ['carol', 'bob'],
  ['bob', 'alice'],
]);
const fee = (id: string, payer: string, amount: bigint, token = 't'): FeeEvent => ({ id, payer, token, fee: amount });

describe('referralShares', () => {
  it('pays each level its rate of the fee, rounded down, per token', () => {
    const shares = referralShares([fee('1', 'carol', 1_001n), fee('2', 'carol', 10n, 'u')], chain, [
      300_000_000n,
      100_000_000n,
    ]);
    expect(shares.get('bob')?.get('t')).toBe(300n);
    expect(shares.get('alice')?.get('t')).toBe(100n);
    expect(shares.get('bob')?.get('u')).toBe(3n);
    expect(shares.get('alice')?.get('u')).toBe(1n);
  });

  it('pays nothing while no rate is set', () => {
    expect(referralShares([fee('1', 'carol', 1_000n)], chain, []).size).toBe(0);
  });

  it('counts a redelivered event once and refuses a key reused for another fee', () => {
    const event = fee('1', 'carol', 1_000n);
    expect(plain(referralShares([event, event], chain, [500_000_000n]))).toEqual(
      plain(referralShares([event], chain, [500_000_000n])),
    );
    expect(() => referralShares([event, fee('1', 'carol', 999n)], chain, [500_000_000n])).toThrow(RangeError);
  });

  it('refuses a self-referral, a cycle and rates that could pay out more than the fee', () => {
    expect(() => referralShares([fee('1', 'a', 1n)], new Map([['a', 'a']]), [1n])).toThrow(RangeError);
    const cycle = new Map([
      ['a', 'b'],
      ['b', 'a'],
    ]);
    expect(() => referralShares([fee('1', 'a', 1n)], cycle, [1n, 1n, 1n])).toThrow(RangeError);
    expect(() => referralShares([], chain, [600_000_000n, 500_000_000n])).toThrow(RangeError);
    expect(() => referralShares([], chain, [-1n])).toThrow(RangeError);
  });

  it('checks the full chain for cycles while paying only the configured levels', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 30 }),
        fc.integer({ min: 0, max: 5 }),
        fc.nat(),
        (depth, limit, cycleIndex) => {
          const accounts = Array.from({ length: depth + 1 }, (_, i) => String(i));
          const tree = new Map(Array.from({ length: depth }, (_, i) => [String(i), String(i + 1)]));
          const rates = Array<bigint>(limit).fill(100_000_000n);
          const events = [fee('1', '0', 1_000n)];
          const expected = accounts.slice(1, limit + 1).map((account) => [account, [['t', 100n]]]);
          expect(plain(referralShares(events, tree, rates))).toEqual(expected.sort());

          // A naive oracle follows the chain until an account repeats, independent of payout depth.
          tree.set(String(depth), String(cycleIndex % accounts.length));
          const visited = ['0'];
          let at = tree.get('0');
          while (at !== undefined && !visited.includes(at)) {
            visited.push(at);
            at = tree.get(at);
          }
          expect(at).toBeDefined();
          expect(() => referralShares(events, tree, rates)).toThrow(RangeError);
        },
      ),
    );
  });

  it('gives equal shares however the events are ordered or repeated, and never pays out more than the fees', () => {
    const accounts = ['a', 'b', 'c', 'd'];
    // An account's referrer is an earlier one in the list, so the tree has no cycle.
    const tree = new Map([
      ['b', 'a'],
      ['c', 'b'],
      ['d', 'b'],
    ]);
    const events = fc.uniqueArray(
      fc.record({
        id: fc.string({ minLength: 1, maxLength: 4 }),
        payer: fc.constantFrom(...accounts),
        token: fc.constantFrom('t', 'u'),
        fee: fc.bigInt({ min: 0n, max: 10n ** 24n }),
      }),
      { selector: (e) => e.id, maxLength: 12 },
    );
    const rates = fc.array(fc.bigInt({ min: 0n, max: 250_000_000n }), { maxLength: 4 });
    fc.assert(
      fc.property(
        events.chain((list) =>
          fc.tuple(fc.constant(list), fc.shuffledSubarray([...list, ...list], { minLength: list.length * 2 })),
        ),
        rates,
        ([list, replay], ratesBillionths) => {
          const a = referralShares(list, tree, ratesBillionths);
          const b = referralShares(replay, tree, ratesBillionths);
          expect(plain(b)).toEqual(plain(a));
          for (const token of ['t', 'u']) {
            const paid = [...a.values()].reduce((sum, byToken) => sum + (byToken.get(token) ?? 0n), 0n);
            const collected = list.filter((e) => e.token === token).reduce((sum, e) => sum + e.fee, 0n);
            expect(paid).toBeLessThanOrEqual(collected);
          }
        },
      ),
    );
  });
});
