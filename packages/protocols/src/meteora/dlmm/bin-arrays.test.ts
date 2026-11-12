import { describe, expect, it } from 'vitest';
import { meteoraLbPair } from '../../../tests/index.ts';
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
    expect(result.beyond).toBe(false);
  });

  it('maps the first and last bit of the bitmap', () => {
    const edge = { ...pair, binArrayBitmap: [1n, ...Array(14).fill(0n), 1n << 63n] };
    expect(binArrayIndexes(edge, key, null, program)).toMatchObject({ ok: true, indexes: [-512, 511] });
  });

  it('reports arrays beyond the bitmap from a non-empty extension, and none from an empty one', () => {
    const owned = base58(new Uint8Array(32).fill(1));
    const set = extension((data) => {
      data[100] = 4;
    });
    expect(binArrayIndexes(pair, owned, extension(), program)).toMatchObject({ ok: true, beyond: false });
    expect(binArrayIndexes(pair, owned, set, program)).toMatchObject({ ok: true, beyond: true });
  });

  it('refuses another owner, another account, a short account and another pool', () => {
    const refused = (account: { owner: string; data: Uint8Array }) => binArrayIndexes(pair, key, account, program).ok;
    expect(refused({ ...extension(), owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' })).toBe(false);
    expect(refused({ ...extension(), data: new Uint8Array(1576) })).toBe(false);
    expect(refused({ ...extension(), data: extension().data.subarray(0, 100) })).toBe(false);
    expect(refused(extension())).toBe(false);
  });
});
