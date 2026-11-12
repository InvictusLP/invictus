import type { DB } from '@invictus/db';
import { type Kysely, sql } from 'kysely';
import type { Handlers, Queues } from '../queues.ts';
import { type NotifiedRule, storeNotification } from './alert-notify.ts';

type LoginSettings = Readonly<{ tick_s: number; batch: number; lookback_s: number }>;

export type AlertLoginReport = Readonly<{ signIns: number; notified: number }>;

const TITLE = 'New sign-in to your account';
const HREF = '/settings';

type Row = NotifiedRule & { session: string };

/**
 * One pass over the sessions opened in the last `lookback_s` seconds, `batch` to a page in the order of their ids: a
 * session that is not the account's first (the first is the sign-up itself) notifies each enabled, unmuted `new-login`
 * rule of the account once. The session's public id in the notification's payload and the unique index on it make a
 * repeat of the pass, or an overlap of two lookbacks, store nothing new. A sign-in is never held back by a cooldown.
 */
export async function evaluateLoginAlerts(
  db: Kysely<DB>,
  now: Date,
  batch: number,
  lookbackSeconds: number,
): Promise<AlertLoginReport> {
  const report = { signIns: 0, notified: 0 };
  const since = new Date(now.getTime() - lookbackSeconds * 1000);
  let after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const page = await db.transaction().execute(async (trx) => {
      const { rows: sessions } = await sql<{ id: string; public_id: string; principal_id: string }>`
        SELECT s.id, s.public_id, s.principal_id FROM users.sessions s
        WHERE s.created_at > ${since} AND s.id > ${after}::uuid
          AND EXISTS (SELECT 1 FROM users.sessions o WHERE o.principal_id = s.principal_id AND o.created_at < s.created_at)
        ORDER BY s.id LIMIT ${batch}`.execute(trx);
      let notified = 0;
      if (sessions.length > 0) {
        const { rows } = await sql<Row>`
          SELECT r.id, r.principal_id, r.kind, r.subject, r.delivery, x.public_id AS session
          FROM unnest(${sessions.map((s) => s.public_id)}::text[], ${sessions.map((s) => s.principal_id)}::uuid[])
            AS x(public_id, principal_id)
          JOIN alert.rules r ON r.principal_id = x.principal_id
          WHERE r.kind = 'new-login' AND r.enabled AND r.deleted_at IS NULL AND r.subject IS NULL
            AND (r.muted_until IS NULL OR r.muted_until <= ${now})`.execute(trx);
        for (const row of rows)
          if (await storeNotification(trx, row, { title: TITLE, href: HREF, payload: { session: row.session } }, now))
            notified += 1;
      }
      return { size: sessions.length, last: sessions.at(-1)?.id, notified };
    });
    report.signIns += page.size;
    report.notified += page.notified;
    if (!page.last || page.size < batch) break;
    after = page.last;
  }
  return report;
}

export type AlertLoginOptions = Readonly<{
  db: Kysely<DB>;
  queues: Queues;
  settings: () => LoginSettings;
  now: () => number;
  onReport: (report: AlertLoginReport) => void;
}>;

/** The `alert-login` job: sign-in alerts, once a minute by default. */
export function createAlertLogin(options: AlertLoginOptions) {
  const handler: NonNullable<Handlers['alert-login']> = async () => {
    const { batch, lookback_s } = options.settings();
    options.onReport(await evaluateLoginAlerts(options.db, new Date(options.now()), batch, lookback_s));
  };
  return {
    handler,
    schedule: () => options.queues.schedule('alert-login', { tick: 0 }, options.settings().tick_s * 1000),
  };
}
