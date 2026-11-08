import type { InvictusEnv, PoolTopicPayload } from '@invictus/contracts/internal';
import { type LivePort, publishPoolDelta } from '@invictus/data';
import type { PoolDraft } from '../define.ts';
import type { BatchOutput } from '../indexing/context.ts';
import type { PoolDirectory } from '../store/flush.ts';

/** The live fields a draft knows, as text; a field the batch has not learned is absent, not zero. */
function fieldsOf(draft: PoolDraft) {
  const fields: Record<string, string> = {};
  if (draft.sqrtPrice !== null) fields.sqrtPrice = draft.sqrtPrice.toString();
  if (draft.tick !== null) fields.tick = String(draft.tick);
  if (draft.activeBinId !== null) fields.activeBinId = String(draft.activeBinId);
  if (draft.liquidity !== null) fields.liquidity = draft.liquidity.toString();
  if (draft.reserve0 !== null) fields.reserve0 = draft.reserve0.toString();
  if (draft.reserve1 !== null) fields.reserve1 = draft.reserve1.toString();
  if (draft.feePpb !== null) fields.feePpb = draft.feePpb.toString();
  return fields;
}

/**
 * Publishes the latest state of every pool a flushed batch touched, each under the revision of the last event that
 * touched it; a pool a newer batch already published is left alone. At most `concurrency` scripts are in flight.
 * Returns the pools whose state was stored.
 */
export async function publishWarm(
  port: LivePort,
  env: InvictusEnv,
  directory: PoolDirectory,
  touched: BatchOutput['touched'],
  concurrency: number,
): Promise<readonly string[]> {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new RangeError('concurrency is a positive integer');
  const payloads: { poolId: string; payload: PoolTopicPayload }[] = [];
  for (const [pool, state] of touched) {
    const record = directory.get(pool);
    if (record === undefined) throw new Error(`pool ${pool} has no row to publish under`);
    const fields = fieldsOf(state.draft);
    if (Object.keys(fields).length > 0)
      payloads.push({ poolId: record.poolId, payload: { writer: 'event', rev: state.revision.toString(), fields } });
  }
  const stored: string[] = [];
  for (let i = 0; i < payloads.length; i += concurrency) {
    const part = payloads.slice(i, i + concurrency);
    const written = await Promise.all(part.map(({ poolId, payload }) => publishPoolDelta(port, env, poolId, payload)));
    part.forEach(({ poolId }, index) => {
      if (written[index]) stored.push(poolId);
    });
  }
  return stored;
}
