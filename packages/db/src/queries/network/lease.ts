import { type Kysely, sql } from 'kysely';
import type { DB, IndexerLease } from '../../schema.ts';

// Write path: a process owns a chain's tail or a loop while it holds the (kind, scope) row, instead of a session
// advisory lock that PgBouncer's transaction mode would not keep. All three address one row by the primary key. The
// database role sees only its own kinds (row-level security), so a worker cannot take
// 'indexer'. A holder names one process run (a random suffix per start), so a late renew or release from an earlier run
// never touches a later holder's lease.

export interface LeaseKey {
  kind: IndexerLease['kind'];
  scope: string;
  holder: string;
}

const expiry = (ttlMs: number) => {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0)
    throw new RangeError(`lease ttl must be a positive number of ms, got ${ttlMs}`);
  return sql<Date>`clock_timestamp() + make_interval(secs => ${ttlMs / 1000})`;
};

/** Takes the lease when it is free or lapsed; false when another holder's has not expired. */
export const acquireLease = async (db: Kysely<DB>, lease: LeaseKey, ttlMs: number): Promise<boolean> => {
  const row = await db
    .insertInto('system.indexer_lease')
    .values({ ...lease, expires_at: expiry(ttlMs) })
    .onConflict((oc) =>
      oc
        .columns(['kind', 'scope'])
        .doUpdateSet((eb) => ({ holder: eb.ref('excluded.holder'), expires_at: eb.ref('excluded.expires_at') }))
        .where(sql<boolean>`system.indexer_lease.expires_at < clock_timestamp()`),
    )
    .returning('holder')
    .executeTakeFirst();
  return row?.holder === lease.holder;
};

/** Extends a lease the holder still owns; false once it lapsed or was taken, and the holder must stop. */
export const renewLease = async (db: Kysely<DB>, lease: LeaseKey, ttlMs: number): Promise<boolean> => {
  const renewed = await db
    .updateTable('system.indexer_lease')
    .set({ expires_at: expiry(ttlMs) })
    .where('kind', '=', lease.kind)
    .where('scope', '=', lease.scope)
    .where('holder', '=', lease.holder)
    .where('expires_at', '>', sql<Date>`clock_timestamp()`)
    .executeTakeFirst();
  return renewed.numUpdatedRows === 1n;
};

/** Lapses the holder's own lease now, so the next process takes it without waiting. */
export const releaseLease = async (db: Kysely<DB>, lease: LeaseKey): Promise<void> => {
  await db
    .updateTable('system.indexer_lease')
    .set({ expires_at: sql<Date>`clock_timestamp()` })
    .where('kind', '=', lease.kind)
    .where('scope', '=', lease.scope)
    .where('holder', '=', lease.holder)
    .execute();
};
