import { createChainId } from '@invictus/core';
import { defineChain, finality, follow, identity, time } from '../../engine/define.ts';

/** 12 s blocks and a finalised head about 64 blocks back: read once a block, final after 64. */
export const ethereum = defineChain({
  id: createChainId('eip155:1'),
  follow: follow.range({ coalesceMs: 12000, maxSpan: 100 }),
  finality: finality.depth({ forkBound: 64 }),
  time: time.headerSeconds(),
  identity: identity.logIndex(),
  audit: { lag: 1 },
});
