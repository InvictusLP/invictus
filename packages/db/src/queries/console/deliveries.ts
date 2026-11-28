import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

export type DeliveryBacklog = Readonly<{
  channel: string;
  pending: number;
  /** When the oldest pending delivery was made (its id is a time-ordered uuid); null when none is pending. */
  oldestPendingAt: Date | null;
  /** Failed deliveries by the reason recorded, most first, at most `reasons` kinds. */
  failed: readonly Readonly<{ reason: string | null; count: number }>[];
}>;

/** Per channel: how many deliveries wait and since when, and why the failed ones failed. Each part reads its own index. */
export const readDeliveryBacklog = async (db: Kysely<DB>, reasons: number): Promise<DeliveryBacklog[]> => {
  const pending = await sql<{ channel: string; pending: string; oldest: Date }>`
    SELECT channel, count(*) AS pending, min(uuid_extract_timestamp(id)) AS oldest
    FROM alert.deliveries WHERE status = 'pending' GROUP BY channel`.execute(db);
  const failed = await sql<{ channel: string; error: string | null; count: string }>`
    SELECT channel, error, count(*) AS count FROM alert.deliveries WHERE status = 'failed'
    GROUP BY channel, error ORDER BY count(*) DESC, error LIMIT ${reasons}`.execute(db);
  const channels = new Map<
    string,
    { pending: number; oldestPendingAt: Date | null; failed: DeliveryBacklog['failed'][number][] }
  >();
  const entry = (channel: string) => {
    const found = channels.get(channel);
    if (found) return found;
    const created = {
      pending: 0,
      oldestPendingAt: null as Date | null,
      failed: [] as DeliveryBacklog['failed'][number][],
    };
    channels.set(channel, created);
    return created;
  };
  for (const row of pending.rows)
    Object.assign(entry(row.channel), { pending: Number(row.pending), oldestPendingAt: row.oldest });
  for (const row of failed.rows) entry(row.channel).failed.push({ reason: row.error, count: Number(row.count) });
  return [...channels]
    .map(([channel, value]) => ({ channel, ...value }))
    .sort((a, b) => a.channel.localeCompare(b.channel));
};
