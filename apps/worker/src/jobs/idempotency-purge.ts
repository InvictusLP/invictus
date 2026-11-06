import type { DB } from '@invictus/db';
import { type Kysely, sql } from 'kysely';
import type { Handlers, Queues } from '../queues.ts';

export type IdempotencyPurgeSettings = Readonly<{ tick_s: number; batch: number }>;

/**
 * Deletes the keys that expired before `now`, about `batch` rows to a statement, oldest first, until none is left. A key
 * that has not expired is never selected, and a second run finds nothing more to delete. Returns the rows deleted.
 */
export async function purgeIdempotencyKeys(db: Kysely<DB>, now: Date, batch: number): Promise<number> {
  let purged = 0;
  for (;;) {
    // The worker may read only `expires_at`: the batch is the rows up to the `batch`th oldest expiry, so equal expiries
    // can make it a few rows larger, never smaller than asked while rows remain.
    const { numAffectedRows } = await sql`
      DELETE FROM system.idempotency_keys WHERE expires_at < ${now} AND expires_at <= (
        SELECT max(expires_at) FROM (
          SELECT expires_at FROM system.idempotency_keys WHERE expires_at < ${now} ORDER BY expires_at LIMIT ${batch}) oldest)`.execute(
      db,
    );
    const deleted = Number(numAffectedRows ?? 0n);
    purged += deleted;
    if (deleted < batch) return purged;
  }
}

export type IdempotencyPurgeOptions = Readonly<{
  db: Kysely<DB>;
  queues: Queues;
  settings: () => IdempotencyPurgeSettings;
  now: () => number;
  onReport: (purged: number) => void;
}>;

/** The `idempotency-purge` job: expired idempotency keys, deleted once a day by default. */
export function createIdempotencyPurge(options: IdempotencyPurgeOptions) {
  const handler: NonNullable<Handlers['idempotency-purge']> = async () => {
    options.onReport(await purgeIdempotencyKeys(options.db, new Date(options.now()), options.settings().batch));
  };
  return {
    handler,
    schedule: () => options.queues.schedule('idempotency-purge', { day: 0 }, options.settings().tick_s * 1000),
  };
}
