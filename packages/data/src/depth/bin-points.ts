import { z } from 'zod';
import { MAX_DEPTH_BYTES } from './ticks.ts';

const amount = z.string().regex(/^(0|[1-9][0-9]{0,19})$/);

const point = z.strictObject({
  /** The bin's id: its price is `(1 + binStep / 10000) ^ bin`. */
  bin: z.int().min(-2_000_000).max(2_000_000),
  /** What the bin holds of token X and of token Y, base units (u64); a bin holding neither is not listed. */
  x: amount,
  y: amount,
});

// jsonb: per point an array entry (4), object header (4), three object entries (12), key bytes (3), the two strings,
// and at most 15 bytes for the aligned bin numeric, plus the 8 bytes of root and array header.
const fitsStoredDepth = (points: readonly BinPoint[]): boolean =>
  JSON.stringify(points).length <= MAX_DEPTH_BYTES &&
  points.reduce((size, p) => size + 38 + p.x.length + p.y.length, 8) <= 262_144;

/** The non-empty bins of a bin pool, ascending and unique, within the stored size. */
export const binPointsSchema = z
  .array(point)
  .refine((points) => points.every((p, i) => i === 0 || (points[i - 1] as { bin: number }).bin < p.bin), {
    message: 'bins must ascend and be unique',
  })
  .refine(fitsStoredDepth, { message: 'distribution too large' });

export type BinPoint = z.infer<typeof point>;
