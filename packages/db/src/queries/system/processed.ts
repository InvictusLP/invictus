import type { Kysely } from 'kysely';
import type { DB } from '../../schema.ts';

// Write path: a consumer records an event id in the same transaction as the event's effect, by the primary key
// (consumer, event_id). False means it was already processed and the effect must be skipped.
export const markProcessed = async (db: Kysely<DB>, consumer: string, eventId: bigint): Promise<boolean> => {
  const done = await db
    .insertInto('system.processed_events')
    .values({ consumer, event_id: eventId })
    .onConflict((oc) => oc.doNothing())
    .executeTakeFirst();
  return done.numInsertedOrUpdatedRows === 1n;
};
