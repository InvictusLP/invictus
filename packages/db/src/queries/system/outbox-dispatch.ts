import { type Kysely, sql, type Transaction } from 'kysely';
import type { DB } from '../../schema.ts';

// Read path of the worker's dispatcher, the only writer of `dispatched_at`. A batch is claimed inside a transaction
// with `FOR UPDATE SKIP LOCKED`, so two dispatchers never take the same row, and marked in the same transaction after
// the queue has confirmed every job. The partial index on `id where dispatched_at is null` serves the claim.

export interface OutboxRow {
  id: string;
  topic: string;
  key: string;
  payload: unknown;
}

/** The oldest undispatched rows, by id, locked until the transaction ends. */
export const claimOutbox = async (trx: Transaction<DB>, limit: number): Promise<OutboxRow[]> =>
  (
    await sql<OutboxRow>`
      SELECT id::text AS id, topic, key, payload FROM system.outbox
      WHERE dispatched_at IS NULL ORDER BY id LIMIT ${limit} FOR UPDATE SKIP LOCKED`.execute(trx)
  ).rows;

/** Marks rows dispatched; a row already marked keeps its first time. */
export const markDispatched = async (trx: Transaction<DB>, ids: readonly string[]): Promise<void> => {
  if (ids.length === 0) return;
  await sql`
    UPDATE system.outbox SET dispatched_at = now()
    WHERE id = ANY(${ids}::bigint[]) AND dispatched_at IS NULL`.execute(trx);
};

/** Rows dispatched in the last `windowS` seconds, oldest first, after `afterId`: what a lost queue has to be fed again. */
export const listDispatched = async (
  db: Kysely<DB>,
  windowS: number,
  afterId: string,
  limit: number,
): Promise<OutboxRow[]> =>
  (
    await sql<OutboxRow>`
      SELECT id::text AS id, topic, key, payload FROM system.outbox
      WHERE dispatched_at > now() - make_interval(secs => ${windowS}) AND id > ${afterId}::bigint
      ORDER BY id LIMIT ${limit}`.execute(db)
  ).rows;
