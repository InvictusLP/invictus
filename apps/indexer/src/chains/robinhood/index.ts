import { createChainId } from '@invictus/core';
import { defineChain, finality, follow, identity, time } from '../../engine/define.ts';

/** 100 ms blocks, read every 300 ms. The provider's `safe` tag went back thousands of blocks, so finality is by depth. */
export const robinhood = defineChain({
  id: createChainId('eip155:4663'),
  follow: follow.range({ coalesceMs: 300, maxSpan: 200 }),
  finality: finality.depth({ forkBound: 4_000 }),
  time: time.headerSeconds(),
  identity: identity.logIndex(),
  audit: { lag: 3 },
});
