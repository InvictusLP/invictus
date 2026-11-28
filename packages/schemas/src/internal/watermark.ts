// `wm:{chain}`: how far the indexer has flushed a chain (freshness.md §3.1).
import { z } from 'zod';
import { count } from '../common.ts';

export const watermark = /* @__PURE__ */ z.strictObject({
  block: count,
  blockTimeMs: count,
  flushedAtMs: count,
});
export type Watermark = z.infer<typeof watermark>;
