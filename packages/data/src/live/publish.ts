import { type InvictusEnv, type PoolTopicPayload, poolKey, topicChannel } from '@invictus/contracts/internal';
import type { LivePort } from './port.ts';
import { padRevision } from './revision.ts';
import { SET_IF_NEWER } from './scripts/set-if-newer.ts';

/**
 * Stores a pool's live fields under their writer's revision and, only if they were newer than what was held, pushes
 * the delta on the pool's topic, both in one script so a retry never sees the state stored without its delta. Call it
 * after the transaction that produced the fields has committed, so a client never sees a value the database may still
 * roll back. Returns whether the fields were stored.
 */
export async function publishPoolDelta(
  port: LivePort,
  env: InvictusEnv,
  pool: string,
  payload: PoolTopicPayload,
): Promise<boolean> {
  const [revisionField, revision] = payload.writer === 'event' ? ['rev', payload.rev] : ['readRev', payload.readRev];
  const pairs = Object.entries(payload.fields).flat();
  const channel = topicChannel(env, `pool/${pool}`);
  const written = await port.run(
    SET_IF_NEWER,
    [poolKey(env, pool)],
    [channel, JSON.stringify(payload), revisionField, padRevision(BigInt(revision)), ...pairs],
  );
  return written === 1;
}
