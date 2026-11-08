import { createChainId } from '@invictus/core';
import { defineChain, finality, follow, identity, time } from '../../engine/define.ts';

/** 0.5 s blocks from a BFT chain: read every 1.5 s, final after 40 blocks (20 s). */
export const arc = defineChain({
  id: createChainId('eip155:5042'),
  follow: follow.range({ coalesceMs: 1500, maxSpan: 300 }),
  finality: finality.depth({ forkBound: 40 }),
  time: time.headerSeconds(),
  identity: identity.logIndex(),
  audit: { lag: 4 },
});
