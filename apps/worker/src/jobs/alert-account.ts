import type { DB } from '@invictus/db';
import { type Kysely, sql, type Transaction } from 'kysely';
import type { Handlers, Queues } from '../queues.ts';
import { type NotifiedRule, storeNotification } from './alert-notify.ts';

type AccountSettings = Readonly<{ tick_s: number; batch: number; lookback_s: number }>;

export type AlertAccountReport = Readonly<{ signIns: number; keyExports: number; notified: number }>;

type Event = { id: string; key: string; principal_id: string };
type Kind = Readonly<{
  rule: 'new-login' | 'key-export';
  title: string;
  href: string;
  /** The notification payload field that names the event, which the unique index on it makes once-only. */
  field: 'session' | 'stepUp';
}>;
const SIGN_IN: Kind = { rule: 'new-login', title: 'New sign-in to your account', href: '/settings', field: 'session' };
const KEY_EXPORT: Kind = { rule: 'key-export', title: 'A wallet key was exported', href: '/settings', field: 'stepUp' };

type Row = NotifiedRule & { key: string };

/**
 * Pages through `events` (ids ascending, `batch` to a page, one transaction each) and stores, for each event, one
 * notification for each enabled, unmuted account-wide rule of `kind` of the event's account. A cooldown never holds one
 * back; the event's key in the payload and the unique index on it make a repeat store nothing.
 */
async function notifyEvents(
  db: Kysely<DB>,
  now: Date,
  batch: number,
  kind: Kind,
  events: (trx: Transaction<DB>, after: string) => Promise<Event[]>,
): Promise<{ events: number; notified: number }> {
  const total = { events: 0, notified: 0 };
  let after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const page = await db.transaction().execute(async (trx) => {
      const found = await events(trx, after);
      let notified = 0;
      if (found.length > 0) {
        const { rows } = await sql<Row>`
          SELECT r.id, r.principal_id, r.kind, r.subject, r.delivery, x.key
          FROM unnest(${found.map((e) => e.key)}::text[], ${found.map((e) => e.principal_id)}::uuid[])
            AS x(key, principal_id)
          JOIN alert.rules r ON r.principal_id = x.principal_id
          WHERE r.kind = ${kind.rule} AND r.enabled AND r.deleted_at IS NULL AND r.subject IS NULL
            AND (r.muted_until IS NULL OR r.muted_until <= ${now})`.execute(trx);
        for (const row of rows)
          if (
            await storeNotification(
              trx,
              row,
              { title: kind.title, href: kind.href, payload: { [kind.field]: row.key } },
              now,
            )
          )
            notified += 1;
      }
      return { size: found.length, last: found.at(-1)?.id, notified };
    });
    total.events += page.size;
    total.notified += page.notified;
    if (!page.last || page.size < batch) return total;
    after = page.last;
  }
}

/**
 * One pass over what happened in the last `lookbackSeconds`: a session that is not the account's first (the first is
 * the sign-up itself) notifies its account's `new-login` rules, and a step-up to export a key that was used notifies
 * its account's `key-export` rules.
 */
export async function evaluateAccountAlerts(
  db: Kysely<DB>,
  now: Date,
  batch: number,
  lookbackSeconds: number,
): Promise<AlertAccountReport> {
  const since = new Date(now.getTime() - lookbackSeconds * 1000);
  const signIns = await notifyEvents(
    db,
    now,
    batch,
    SIGN_IN,
    async (trx, after) =>
      (
        await sql<Event>`
          SELECT s.id, s.public_id AS key, s.principal_id FROM users.sessions s
          WHERE s.created_at > ${since} AND s.id > ${after}::uuid
            AND EXISTS (SELECT 1 FROM users.sessions o WHERE o.principal_id = s.principal_id AND o.created_at < s.created_at)
          ORDER BY s.id LIMIT ${batch}`.execute(trx)
      ).rows,
  );
  const exports = await notifyEvents(
    db,
    now,
    batch,
    KEY_EXPORT,
    async (trx, after) =>
      (
        await sql<Event>`
          SELECT u.id, u.public_id AS key, u.principal_id FROM users.step_ups u
          WHERE u.action = 'export-key' AND u.used_at > ${since} AND u.id > ${after}::uuid
          ORDER BY u.id LIMIT ${batch}`.execute(trx)
      ).rows,
  );
  return { signIns: signIns.events, keyExports: exports.events, notified: signIns.notified + exports.notified };
}

export type AlertAccountOptions = Readonly<{
  db: Kysely<DB>;
  queues: Queues;
  settings: () => AccountSettings;
  now: () => number;
  onReport: (report: AlertAccountReport) => void;
}>;

/** The `alert-account` job: sign-in and key-export alerts, once a minute by default. */
export function createAlertAccount(options: AlertAccountOptions) {
  const handler: NonNullable<Handlers['alert-account']> = async () => {
    const { batch, lookback_s } = options.settings();
    options.onReport(await evaluateAccountAlerts(options.db, new Date(options.now()), batch, lookback_s));
  };
  return {
    handler,
    schedule: () => options.queues.schedule('alert-account', { tick: 0 }, options.settings().tick_s * 1000),
  };
}
