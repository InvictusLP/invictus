import { createChainId } from '@invictus/core';
import { defineChain, finality, follow, identity, time } from '../../engine/define.ts';

/** 0.45 s blocks with no reorg in an hour of heads: read every 1.5 s, final after 200 blocks (90 s). */
export const bsc = defineChain({
  id: createChainId('eip155:56'),
  follow: follow.range({ coalesceMs: 1500, maxSpan: 500 }),
  finality: finality.depth({ forkBound: 200 }),
  time: time.headerSeconds(),
  identity: identity.logIndex(),
  audit: { lag: 5 },
});
