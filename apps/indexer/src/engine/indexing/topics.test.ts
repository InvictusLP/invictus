import { describe, expect, it } from 'vitest';
import config from '../../../config.ts';
import { buildRegistry } from '../registry.ts';
import { topicsOf } from './topics.ts';

const { pairs } = buildRegistry(config);
// keccak256 of the signatures, as the chain emits them.
const V3_SWAP = '0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67';
// PancakeSwap v3's Swap also carries the protocol fees set aside, so its signature and topic0 differ.
const PANCAKE_V3_SWAP = '0x19b47279256b2a23a1665c810c8d55a1758940ee09377d4f8d26497a3577dc83';
// A Uniswap v2 pair's Swap (Ramses v2 emits it too).
const V2_SWAP = '0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822';
// An Aerodrome v2 pool's Swap indexes `to` as well, so its topic0 differs from the pair's.
const AERODROME_V2_SWAP = '0xb3e2773606abfd36b5bd91394b3a54d1398336c65005baf7bf7a05efeffaf75b';
// PancakeSwap Infinity's Swap adds the protocol fee: Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24,uint16).
const INFINITY_SWAP = '0x04206ad2b7c0f463bff3dd4f33c5735b0f2957a351e4f79763a4fa9e775dd237';
// Infinity Bin's Swap carries the active bin: Swap(bytes32,address,int128,int128,uint24,uint24,uint16).
const INFINITY_BIN_SWAP = '0x3e8aae37f890eb1f9d63dd4d2062f3f0be757848a0f0760e4f3e53dad556e861';
// Ramses DLMM's Swap is emitted per bin: Swap(address,address,uint24,bytes32,bytes32,uint24,bytes32,bytes32).
const DLMM_SWAP = '0xad7d6f97abf51ce18e17a38f4d70e975be9c0708474987bb3e26ad21bd93ca70';
// Metric's Swap(address,address,uint256,uint256,uint256): one terminal event per swap.
const METRIC_SWAP = '0x9734819749a91fc3be03ea83205f924ee08479bd3f0da48efc91d94d050cac1e';
const V4_SWAP = '0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f';

describe('topicsOf', () => {
  it('names the Swap event of each variant by its topic0', () => {
    expect(topicsOf(pairs, 'Swap').sort()).toEqual(
      [
        V2_SWAP,
        AERODROME_V2_SWAP,
        V3_SWAP,
        V4_SWAP,
        PANCAKE_V3_SWAP,
        INFINITY_SWAP,
        INFINITY_BIN_SWAP,
        DLMM_SWAP,
        METRIC_SWAP,
      ].sort(),
    );
  });

  it('lists every handled event once', () => {
    const all = topicsOf(pairs);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toEqual(
      expect.arrayContaining([
        V2_SWAP,
        AERODROME_V2_SWAP,
        V3_SWAP,
        V4_SWAP,
        PANCAKE_V3_SWAP,
        INFINITY_SWAP,
        INFINITY_BIN_SWAP,
        DLMM_SWAP,
        METRIC_SWAP,
      ]),
    );
    expect(all.length).toBeGreaterThan(2);
  });

  it('is empty for an event no handler names', () => {
    expect(topicsOf(pairs, 'Nothing')).toEqual([]);
  });
});
