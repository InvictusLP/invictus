import { describe, expect, it } from 'vitest';
import { meteoraBitmapExtensions, meteoraLbPair } from '../../../tests/index.ts';
import { base58 } from '../../decode/base58.ts';
import { binArrayIndexes } from './bin-arrays.ts';
import { decodeLbPair } from './pool.ts';

const program = meteoraLbPair.owner;
const decoded = decodeLbPair(meteoraLbPair, program);
if (!decoded.ok) throw new Error('fixture does not decode');
const { pair } = decoded;
const key = 'BGm1tav58oGcsQJehL9WXBFXF7D27vZsKefj4xJKD5Y';

const extension = (change: (data: Uint8Array) => void = () => {}) => {
  const data = new Uint8Array(1576);
  data.set([80, 111, 124, 113, 55, 237, 18, 5]);
  data.set(new Uint8Array(32).fill(1), 8);
  change(data);
  return { owner: program, data };
};

describe('binArrayIndexes', () => {
  it('lists the arrays of the pool bitmap ascending, with bit i as index i - 512', () => {
    const result = binArrayIndexes(pair, key, null, program);
    if (!result.ok) throw new Error(result.error.message);
    const { indexes } = result;
    expect(indexes.length).toBeGreaterThan(0);
    expect(indexes).toEqual([...new Set(indexes)].sort((a, b) => a - b));
    expect(indexes.every((i) => i >= -512 && i < 512)).toBe(true);
    // the active bin's array is initialised
    expect(indexes).toContain(Math.floor(pair.activeId / 70));
  });

  it('maps the first and last bit of the bitmap', () => {
    const edge = { ...pair, binArrayBitmap: [1n, ...Array(14).fill(0n), 1n << 63n] };
    expect(binArrayIndexes(edge, key, null, program)).toMatchObject({ ok: true, indexes: [-512, 511] });
  });

  it('lists nothing more from an empty extension, and the arrays of a set one on each side, ascending', () => {
    const owned = base58(new Uint8Array(32).fill(1));
    const own = binArrayIndexes(pair, owned, null, program);
    expect(binArrayIndexes(pair, owned, extension(), program)).toEqual(own);
    // Positive row 0 bit 0 is 512, row 1 bit 3 is 1,027; negative row 0 bit 0 is -513, row 2 bit 7 is -1,544.
    const set = extension((data) => {
      data[40] = 1;
      data[40 + 64 + 0] = 8;
      data[40 + 768] = 1;
      data[40 + 768 + 2 * 64] = 128;
    });
    const result = binArrayIndexes(pair, owned, set, program);
    if (!result.ok || !own.ok) throw new Error('refused');
    expect(result.indexes).toEqual([-1544, -513, ...own.indexes, 512, 1027]);
  });

  it('places the arrays of two real mainnet extensions, one on each side, every one found on mainnet', () => {
    for (const real of meteoraBitmapExtensions.extensions) {
      const empty = { ...pair, binArrayBitmap: Array(16).fill(0n) };
      const result = binArrayIndexes(
        empty,
        real.pool,
        { owner: meteoraBitmapExtensions.owner, data: real.data },
        program,
      );
      expect(result).toEqual({ ok: true, indexes: real.indexes });
    }
  });

  it('refuses another owner, another account, a short account and another pool', () => {
    const refused = (account: { owner: string; data: Uint8Array }) => binArrayIndexes(pair, key, account, program).ok;
    expect(refused({ ...extension(), owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' })).toBe(false);
    expect(refused({ ...extension(), data: new Uint8Array(1576) })).toBe(false);
    expect(refused({ ...extension(), data: extension().data.subarray(0, 100) })).toBe(false);
    expect(refused(extension())).toBe(false);
  });
});
