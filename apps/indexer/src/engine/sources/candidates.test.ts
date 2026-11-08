import { createChainId } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import config from '../../../config.ts';
import { buildRegistry } from '../registry.ts';
import { candidatesOf } from './candidates.ts';

describe('candidatesOf', () => {
  it('offers the pool sources that can be verified, with the factories of their chain', async () => {
    const pairs = buildRegistry(config).pairsOf(createChainId('eip155:4663'));
    const candidates = candidatesOf(pairs, async () => []);
    // The v3 variants have a pool source behind a factory; v4 keeps its pools inside the manager and has none.
    expect(candidates.map((candidate) => candidate.entry)).toEqual([
      { pair: 'uniswap/v3', source: 'Pool' },
      { pair: 'ramses/v3', source: 'Pool' },
    ]);
    const asked: unknown[] = [];
    const reads = candidatesOf(pairs, async (members) => {
      asked.push(members.length);
      return members.map(() => ({ ok: false as const }));
    });
    expect(await reads[0]?.verify(['0x00000000000000000000000000000000000000a1'])).toEqual(['foreign']);
    expect(asked).toEqual([4]);
  });
});
