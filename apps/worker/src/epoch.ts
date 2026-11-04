import { randomUUID } from 'node:crypto';
import type { DB } from '@invictus/db';
import type { Redis } from 'ioredis';
import { type Kysely, sql, type Transaction } from 'kysely';

export const epochKey = (prefix: string) => `${prefix}:epoch`;

/** Any fixed number: the transactions that write the epoch take this advisory lock, so one of them writes. */
const EPOCH_LOCK = 7_302_118;

type Handle = Kysely<DB> | Transaction<DB>;

const storedEpoch = async (db: Handle): Promise<string | undefined> =>
  (await sql<{ epoch: string }>`SELECT epoch::text FROM system.queue_epoch`.execute(db)).rows[0]?.epoch;

/**
 * Detects a lost queue and rebuilds it before any job runs. The queue Redis and Postgres each hold the epoch, a random
 * id written when the queue was last rebuilt; a Redis that was flushed, restored or replaced does not match. Then
 * `rebuild` enqueues again whatever Postgres says is unfinished under the same derived job ids (so a job that
 * survived is not run twice), and both sides get a new epoch. A crash before the epochs are written only repeats the
 * rebuild, and so does a second process doing the same at once: the first to write wins, the other finds them equal.
 */
export async function ensureEpoch(options: {
  db: Kysely<DB>;
  redis: Redis;
  prefix: string;
  rebuild: () => Promise<void>;
}): Promise<'intact' | 'rebuilt'> {
  const { db, redis, prefix, rebuild } = options;
  const key = epochKey(prefix);
  const matches = async (handle: Handle) => {
    const [held, stored] = await Promise.all([redis.get(key), storedEpoch(handle)]);
    return held !== null && held === stored;
  };
  if (await matches(db)) return 'intact';
  await rebuild();
  await db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(${EPOCH_LOCK})`.execute(trx);
    if (await matches(trx)) return;
    const epoch = randomUUID();
    await sql`
      INSERT INTO system.queue_epoch (epoch, written_at) VALUES (${epoch}::uuid, now())
      ON CONFLICT (one) DO UPDATE SET epoch = excluded.epoch, written_at = excluded.written_at`.execute(trx);
    // Redis last: if it fails the transaction rolls back and the epochs still differ.
    await redis.set(key, epoch);
  });
  return 'rebuilt';
}
