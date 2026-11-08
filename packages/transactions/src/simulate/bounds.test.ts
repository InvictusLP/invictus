import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type Asset, type BalanceChange, boundsFrom, checkBounds } from './bounds.ts';

const A = '0x00000000000000000000000000000000000000a1' as Asset;
const B = '0x00000000000000000000000000000000000000b2' as Asset;
const amount = fc.bigInt({ min: 1n, max: 10n ** 30n });
const slippage = fc.bigInt({ min: 0n, max: 1_000_000_000n });

const ASSETS: Asset[] = ['native', A, B, '0x00000000000000000000000000000000000000c3'];
const changesOf = fc.array(
  fc.record({ asset: fc.constantFrom(...ASSETS), delta: fc.bigInt({ min: -(10n ** 24n), max: 10n ** 24n }) }),
  {
    maxLength: 12,
  },
);

/** The oracle of the net: the sum of the deltas of one asset, by a filter over the whole list, no map. */
const netOracle = (changes: readonly BalanceChange[], asset: Asset) =>
  changes.filter((change) => change.asset === asset).reduce((sum, change) => sum + change.delta, 0n);

describe('against independent oracles', () => {
  it('boundsFrom: an asset that net left gets exactly that as its maximum, one that net arrived gets the rounded-up share', () => {
    fc.assert(
      fc.property(changesOf, slippage, (changes, slip) => {
        const bounds = boundsFrom(changes, slip);
        for (const asset of ASSETS) {
          const net = netOracle(changes, asset);
          const found = bounds.filter((bound) => bound.asset === asset);
          if (net === 0n) expect(found).toEqual([]);
          else if (net < 0n) expect(found).toEqual([{ asset, maxOut: -net, minIn: 0n }]);
          else {
            // ceil(net * (1 - slip)) by trial: the smallest m with m * 1e9 >= net * (1e9 - slip).
            const target = net * (1_000_000_000n - slip);
            const minIn = (found[0] as { minIn: bigint }).minIn;
            expect(minIn * 1_000_000_000n >= target).toBe(true);
            expect((minIn - 1n) * 1_000_000_000n < target || minIn === 0n).toBe(true);
          }
        }
      }),
    );
  });

  it('checkBounds: refuses exactly when some asset left more than named, left unnamed, or arrived under its minimum', () => {
    const boundsOf = fc.array(
      fc.record({
        asset: fc.constantFrom(...ASSETS),
        maxOut: fc.bigInt({ min: 0n, max: 10n ** 24n }),
        minIn: fc.bigInt({ min: 0n, max: 10n ** 24n }),
      }),
      { maxLength: 4 },
    );
    fc.assert(
      fc.property(boundsOf, changesOf, (bounds, changes) => {
        const bad = ASSETS.some((asset) => {
          const net = netOracle(changes, asset);
          const named = bounds.filter((candidate) => candidate.asset === asset);
          if (net < 0n && (named.length === 0 || named.some((bound) => -net > bound.maxOut))) return true;
          return named.some((bound) => bound.minIn > 0n && net < bound.minIn);
        });
        expect(checkBounds(bounds, changes) !== undefined).toBe(bad);
      }),
    );
  });
});

describe('boundsFrom and checkBounds', () => {
  it.each([A, 'native'] as const)('enforces every duplicate cap for %s in either order', (asset) => {
    const strict = { asset, maxOut: 10n, minIn: 0n };
    const loose = { asset, maxOut: 100n, minIn: 0n };
    for (const bounds of [
      [strict, loose],
      [loose, strict],
    ]) {
      expect(checkBounds(bounds, [{ asset, delta: -11n }])).toEqual({
        reason: 'outflow-over-bound',
        asset,
        out: 11n,
        maxOut: 10n,
      });
      expect(checkBounds(bounds, [{ asset, delta: -10n }])).toBeUndefined();
    }
  });

  it('enforces every duplicate minimum in either order', () => {
    const strict = { asset: A, maxOut: 0n, minIn: 100n };
    const loose = { asset: A, maxOut: 0n, minIn: 10n };
    for (const bounds of [
      [strict, loose],
      [loose, strict],
    ]) {
      expect(checkBounds(bounds, [{ asset: A, delta: 99n }])).toMatchObject({
        reason: 'inflow-under-bound',
        minIn: 100n,
      });
      expect(checkBounds(bounds, [{ asset: A, delta: 100n }])).toBeUndefined();
    }
  });

  it('accept the simulation they were made from, for any amounts and slippage', () => {
    fc.assert(
      fc.property(amount, amount, slippage, (out, into, slip) => {
        const changes: BalanceChange[] = [
          { asset: A, delta: -out },
          { asset: B, delta: into },
        ];
        expect(checkBounds(boundsFrom(changes, slip), changes)).toBeUndefined();
      }),
    );
  });

  it('refuse one unit more outflow than confirmed, and accept one unit less', () => {
    fc.assert(
      fc.property(amount, (out) => {
        const bounds = boundsFrom([{ asset: A, delta: -out }], 0n);
        expect(checkBounds(bounds, [{ asset: A, delta: -out - 1n }])).toMatchObject({
          reason: 'outflow-over-bound',
          asset: A,
        });
        expect(checkBounds(bounds, [{ asset: A, delta: -out + 1n }])).toBeUndefined();
      }),
    );
  });

  it('hold an arrival to the confirmed minimum, with the slippage rounded against the wallet', () => {
    const bounds = boundsFrom([{ asset: B, delta: 1_000n }], 5_000_000n); // 0.5 %
    expect(bounds).toEqual([{ asset: B, maxOut: 0n, minIn: 995n }]);
    expect(checkBounds(bounds, [{ asset: B, delta: 995n }])).toBeUndefined();
    expect(checkBounds(bounds, [{ asset: B, delta: 994n }])).toMatchObject({
      reason: 'inflow-under-bound',
      minIn: 995n,
    });
    // 3 units at 0.5 % slippage keep 2.985, which rounds up to 3: the bound is never looser than asked.
    expect(boundsFrom([{ asset: B, delta: 3n }], 5_000_000n)).toEqual([{ asset: B, maxOut: 0n, minIn: 3n }]);
  });

  it('refuse an asset leaving that the bounds do not name, and let an unnamed one arrive', () => {
    const bounds = boundsFrom([{ asset: A, delta: -10n }], 0n);
    expect(
      checkBounds(bounds, [
        { asset: A, delta: -10n },
        { asset: B, delta: -1n },
      ]),
    ).toEqual({
      reason: 'unexpected-outflow',
      asset: B,
      out: 1n,
    });
    expect(
      checkBounds(bounds, [
        { asset: A, delta: -10n },
        { asset: B, delta: 5n },
      ]),
    ).toBeUndefined();
  });

  it('refuse an expected arrival that does not come at all, and net several changes of one asset', () => {
    const bounds = boundsFrom([{ asset: B, delta: 100n }], 0n);
    expect(checkBounds(bounds, [])).toMatchObject({ reason: 'inflow-under-bound', in: 0n });
    expect(
      checkBounds(bounds, [
        { asset: B, delta: 150n },
        { asset: B, delta: -50n },
      ]),
    ).toBeUndefined();
    expect(
      checkBounds(bounds, [
        { asset: B, delta: 150n },
        { asset: B, delta: -60n },
      ]),
    ).toMatchObject({ reason: 'inflow-under-bound' });
  });

  it('treat the native coin as an asset like any other, and refuse a slippage outside 0 to 1', () => {
    const bounds = boundsFrom([{ asset: 'native', delta: -5n }], 0n);
    expect(checkBounds(bounds, [{ asset: 'native', delta: -6n }])).toMatchObject({
      reason: 'outflow-over-bound',
      asset: 'native',
    });
    expect(() => boundsFrom([], -1n)).toThrow(RangeError);
    expect(() => boundsFrom([], 1_000_000_001n)).toThrow(RangeError);
  });
});
