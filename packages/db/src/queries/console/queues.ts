import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

export type OutboxBacklog = Readonly<{ topic: string; pending: number; oldestAt: Date }>;
export type WebhookBacklog = Readonly<{ provider: string; pending: number; oldestAt: Date }>;

/** What has not been dispatched, per topic: how many, and when the oldest was written. Topics with none are absent. */
export const readOutboxBacklog = async (db: Kysely<DB>): Promise<OutboxBacklog[]> => {
  const { rows } = await sql<{ topic: string; pending: string; oldest_at: Date }>`
    SELECT topic, count(*) AS pending, min(created_at) AS oldest_at
    FROM system.outbox WHERE dispatched_at IS NULL GROUP BY topic ORDER BY min(created_at), topic`.execute(db);
  return rows.map((row) => ({ topic: row.topic, pending: Number(row.pending), oldestAt: row.oldest_at }));
};

/** Inbound webhooks received and not yet applied, per provider. Providers with none are absent. */
export const readWebhookBacklog = async (db: Kysely<DB>): Promise<WebhookBacklog[]> => {
  const { rows } = await sql<{ provider: string; pending: string; oldest_at: Date }>`
    SELECT provider, count(*) AS pending, min(received_at) AS oldest_at
    FROM system.inbound_webhooks WHERE processed_at IS NULL GROUP BY provider ORDER BY min(received_at), provider`.execute(
    db,
  );
  return rows.map((row) => ({ provider: row.provider, pending: Number(row.pending), oldestAt: row.oldest_at }));
};
