import { createChainId } from '@invictus/core';
import { defineChain, finality, follow, identity, time } from '../../engine/define.ts';

/** 2 s blocks, no reorg in an hour of heads: read every 4 s, final after 300 blocks (10 min). */
export const base = defineChain({
  id: createChainId('eip155:8453'),
  follow: follow.range({ coalesceMs: 4000, maxSpan: 100 }),
  finality: finality.depth({ forkBound: 300 }),
  time: time.headerSeconds(),
  identity: identity.logIndex(),
  audit: { lag: 2 },
});
