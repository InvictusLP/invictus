import { createChainId } from '@invictus/core';
import { defineChain, finality, follow, identity, time } from '../../engine/define.ts';

/** about 1 s blocks: read every 2 s, final after 120 blocks (2 min). */
export const hyperevm = defineChain({
  id: createChainId('eip155:999'),
  follow: follow.range({ coalesceMs: 2000, maxSpan: 300 }),
  finality: finality.depth({ forkBound: 120 }),
  time: time.headerSeconds(),
  identity: identity.logIndex(),
  audit: { lag: 3 },
});
