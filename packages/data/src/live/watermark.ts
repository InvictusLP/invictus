import { type InvictusEnv, topicChannel, type Watermark, watermarkKey } from '@invictus/contracts/internal';
import type { LivePort } from './port.ts';
import { WATERMARK_SET } from './scripts/watermark-set.ts';

/**
 * Stores how far a chain has been flushed and pushes it on the chain's topic, in one script. Call it after the flush
 * has committed. A watermark for an earlier block than the one held is ignored. Returns whether it was stored.
 */
export async function publishWatermark(
  port: LivePort,
  env: InvictusEnv,
  chain: string,
  watermark: Watermark,
): Promise<boolean> {
  const { block, blockTimeMs, flushedAtMs } = watermark;
  const written = await port.run(
    WATERMARK_SET,
    [watermarkKey(env, chain)],
    [
      topicChannel(env, `wm/${chain}`),
      JSON.stringify(watermark),
      String(block),
      String(blockTimeMs),
      String(flushedAtMs),
    ],
  );
  return written === 1;
}

/** The block `chain` has been flushed to, or undefined while no flush has been published. */
export async function readWatermark(port: LivePort, env: InvictusEnv, chain: string): Promise<number | undefined> {
  const held = await port.command(['HGET', watermarkKey(env, chain), 'block']);
  const block = typeof held === 'string' && /^[0-9]{1,15}$/.test(held) ? Number.parseInt(held, 10) : Number.NaN;
  return Number.isSafeInteger(block) && block >= 0 ? block : undefined;
}
