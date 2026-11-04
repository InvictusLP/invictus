import { type InvictusEnv, watermark, watermarkKey } from '@invictus/contracts/internal';
import type { LivePort } from './port.ts';

/** How far the indexer has flushed `chain`, or undefined while it has not, or when the held value is not a watermark. */
export async function readWatermark(port: LivePort, env: InvictusEnv, chain: string): Promise<number | undefined> {
  const held = await port.command(['GET', watermarkKey(env, chain)]);
  if (typeof held !== 'string') return undefined;
  try {
    return watermark.parse(JSON.parse(held)).block;
  } catch {
    return undefined;
  }
}
