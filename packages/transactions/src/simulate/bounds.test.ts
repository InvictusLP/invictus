import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type Asset, type BalanceChange, boundsFrom, checkBounds } from './bounds.ts';

const A = '0x00000000000000000000000000000000000000a1' as Asset;
const B = '0x00000000000000000000000000000000000000b2' as Asset;
const amount = fc.bigInt({ min: 1n, max: 10n ** 30n });
const slippage = fc.bigInt({ min: 0n, max: 1_000_000_000n });

describe('boundsFrom and checkBounds', () => {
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
