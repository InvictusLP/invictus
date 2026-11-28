import { describe, expect, it } from 'vitest';
import { meteoraBinArray, meteoraLbPair } from '../../../tests/index.ts';
import { dlmmProgram } from '../deployments.ts';
import { BINS_PER_ARRAY, crossedBinArrayIndexes, decodeBinArray } from './bins.ts';
import { decodeLbPair } from './pool.ts';
import { binPrice } from './price.ts';

const account = () => ({ owner: meteoraBinArray.owner, data: new Uint8Array(meteoraBinArray.data) });

describe('decodeBinArray', () => {
  it('reads a real array to the values read by hand', () => {
    const result = decodeBinArray(account(), dlmmProgram.address);
    if (!result.ok) throw new Error(result.error.message);
    const e = meteoraBinArray.expected;
    expect(result.array.index).toBe(BigInt(e.index));
    expect(result.array.lbPair).toBe(e.lbPair);
    expect(result.array.bins).toEqual(
      e.bins.map((b) => ({
        amountX: BigInt(b.amountX),
        amountY: BigInt(b.amountY),
        price: BigInt(b.price),
        liquiditySupply: BigInt(b.liquiditySupply),
        openOrderAmount: BigInt(b.openOrderAmount),
        processedOrderRemaining: BigInt(b.processedOrderRemaining),
        limitOrderAskSide: b.limitOrderAskSide,
      })),
    );
  });

  it('belongs to the pool whose active bin it holds, and every stored price is the port exactly (golden)', () => {
    const pool = decodeLbPair({ owner: meteoraLbPair.owner, data: meteoraLbPair.data }, dlmmProgram.address);
    const result = decodeBinArray(account(), dlmmProgram.address);
    if (!pool.ok || !result.ok) throw new Error('decode');
    const { array } = result;
    const first = Number(array.index) * BINS_PER_ARRAY;
    expect(pool.pair.activeId).toBeGreaterThanOrEqual(first);
    expect(pool.pair.activeId).toBeLessThan(first + BINS_PER_ARRAY);
    array.bins.forEach((bin, i) => {
      expect(binPrice(first + i, pool.pair.binStep), `bin ${first + i}`).toBe(bin.price);
    });
  });

  it('refuses another owner, another account type and any other length', () => {
    expect(decodeBinArray({ ...account(), owner: 'x' }, dlmmProgram.address)).toMatchObject({
      error: { reason: 'wrong-owner' },
    });
    const other = account();
    other.data[0] = 0;
    expect(decodeBinArray(other, dlmmProgram.address)).toMatchObject({ error: { reason: 'unknown-account' } });
    expect(decodeBinArray({ ...account(), data: account().data.subarray(1) }, dlmmProgram.address)).toMatchObject({
      error: { reason: 'unknown-account' },
    });
    expect(decodeBinArray({ ...account(), data: account().data.subarray(0, 9000) }, dlmmProgram.address)).toMatchObject(
      { error: { reason: 'malformed-data' } },
    );
  });
});

describe('crossedBinArrayIndexes', () => {
  it('lists every array from the first bin to the last, in either order, as a bin-by-bin oracle does', () => {
    for (let from = -150; from <= 150; from += 7)
      for (let to = -150; to <= 150; to += 11) {
        const oracle = new Set<number>();
        for (let id = Math.min(from, to); id <= Math.max(from, to); id++) oracle.add(Math.floor(id / BINS_PER_ARRAY));
        const expected = [...oracle].sort((a, b) => a - b);
        expect(crossedBinArrayIndexes(from, to)).toEqual(expected);
        expect(crossedBinArrayIndexes(to, from)).toEqual(expected);
      }
  });

  it('puts bin -1 in array -1 and bin 70 in array 1, and refuses a bin that is not an integer', () => {
    expect(crossedBinArrayIndexes(-1, 70)).toEqual([-1, 0, 1]);
    expect(crossedBinArrayIndexes(69, 69)).toEqual([0]);
    expect(() => crossedBinArrayIndexes(1.5, 2)).toThrow('Invalid bin');
  });
});
