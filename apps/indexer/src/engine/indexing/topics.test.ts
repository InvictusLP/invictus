import { describe, expect, it } from 'vitest';
import config from '../../../config.ts';
import { buildRegistry } from '../registry.ts';
import { topicsOf } from './topics.ts';

const { pairs } = buildRegistry(config);
// keccak256 of the signatures, as the chain emits them.
const V3_SWAP = '0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67';
const V4_SWAP = '0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f';

describe('topicsOf', () => {
  it('names the Swap event of each variant by its topic0', () => {
    expect(topicsOf(pairs, 'Swap').sort()).toEqual([V3_SWAP, V4_SWAP].sort());
  });

  it('lists every handled event once', () => {
    const all = topicsOf(pairs);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toEqual(expect.arrayContaining([V3_SWAP, V4_SWAP]));
    expect(all.length).toBeGreaterThan(2);
  });

  it('is empty for an event no handler names', () => {
    expect(topicsOf(pairs, 'Nothing')).toEqual([]);
  });
});
