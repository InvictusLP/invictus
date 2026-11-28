import type { DB } from '@invictus/db';
import { type Kysely, sql } from 'kysely';
import type { Handlers, Queues } from '../queues.ts';

type DigestSettings = Readonly<{ tick_s: number; batch: number; max_lines: number }>;

export type AlertDigestReport = Readonly<{ accounts: number; digests: number }>;

const DAY_S = 86_400;
const HREF = '/alerts';
/** The contract's limit on a delivery's text. */
const TEXT_MAX = 4096;

type Row = { principal_id: string; lines: { title: string; n: number }[] };

/** The day as `YYYY-MM-DD` in UTC. */
const dayText = (dayStartSeconds: number): string => new Date(dayStartSeconds * 1000).toISOString().slice(0, 10);

/**
 * The message of a digest: how many alerts there were, then each title with its count, largest first and at most
 * `maxLines` of them, within the contract's text limit.
 */
export function digestText(day: string, lines: readonly { title: string; n: number }[], maxLines: number): string {
  const total = lines.reduce((sum, line) => sum + line.n, 0);
  const shown = [...lines]
    .sort((a, b) => b.n - a.n || a.title.localeCompare(b.title))
    .slice(0, maxLines)
    .map((line) => `- ${line.title}${line.n > 1 ? ` (x${line.n})` : ''}`);
  const more = lines.length > shown.length ? [`and ${lines.length - shown.length} more kinds`] : [];
  return [`Daily digest of ${day}: ${total} alert${total === 1 ? '' : 's'}`, ...shown, ...more]
    .join('\n')
    .slice(0, TEXT_MAX);
}

/**
 * For the UTC day before `now`, gives each account whose Telegram rules asked for a daily digest one message of what
 * those rules stored that day: a notification of kind `info` named by the day, and a pending Telegram delivery of it. The
 * alerts themselves were stored in the inbox when they happened; a rule with a digest sends nothing to Telegram at once.
 * Accounts are taken `batch` at a time in the order of their ids, each page in one transaction. The notification is
 * unique per account and day, so a repeat of the pass, or one that is late, adds nothing. An account with no such alert
 * that day gets no digest.
 */
export async function sendDigests(
  db: Kysely<DB>,
  now: Date,
  batch: number,
  maxLines: number,
): Promise<AlertDigestReport> {
  const today = Math.floor(now.getTime() / 1000 / DAY_S) * DAY_S;
  const from = new Date((today - DAY_S) * 1000);
  const to = new Date(today * 1000);
  const day = dayText(today - DAY_S);
  const report = { accounts: 0, digests: 0 };
  let after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const page = await db.transaction().execute(async (trx) => {
      const { rows } = await sql<Row>`
        SELECT principal_id, jsonb_agg(jsonb_build_object('title', title, 'n', n) ORDER BY title) AS lines
        FROM (
          SELECT n.principal_id, n.title, count(*)::int AS n
          FROM alert.notifications n
          JOIN alert.rules r ON r.id = n.rule_id AND r.principal_id = n.principal_id
          WHERE n.created_at >= ${from} AND n.created_at < ${to}
            AND r.delivery ->> 'digest' = 'daily' AND r.delivery -> 'channels' ? 'telegram'
            AND n.principal_id > ${after}::uuid
          GROUP BY n.principal_id, n.title) grouped
        GROUP BY principal_id ORDER BY principal_id LIMIT ${batch}`.execute(trx);
      let made = 0;
      for (const row of rows) {
        const total = row.lines.reduce((sum, line) => sum + line.n, 0);
        const note = await sql<{ id: string }>`
          INSERT INTO alert.notifications (principal_id, kind, title, href, payload, created_at)
          VALUES (${row.principal_id}, 'info', ${`Daily digest: ${total} alert${total === 1 ? '' : 's'}`}, ${HREF},
            ${JSON.stringify({ digest: day })}::jsonb, ${now})
          ON CONFLICT DO NOTHING RETURNING id`.execute(trx);
        const id = note.rows[0]?.id;
        if (!id) continue;
        await sql`
          INSERT INTO alert.deliveries (principal_id, notification_id, channel, status, message)
          VALUES (${row.principal_id}, ${id}, 'telegram', 'pending',
            ${JSON.stringify({ kind: 'alert', text: digestText(day, row.lines, maxLines), href: HREF })}::jsonb)
          ON CONFLICT (notification_id, channel) DO NOTHING`.execute(trx);
        made += 1;
      }
      return { accounts: rows.length, last: rows.at(-1)?.principal_id, made };
    });
    report.accounts += page.accounts;
    report.digests += page.made;
    if (!page.last || page.accounts < batch) return report;
    after = page.last;
  }
}

export type AlertDigestOptions = Readonly<{
  db: Kysely<DB>;
  queues: Queues;
  settings: () => DigestSettings;
  now: () => number;
  onReport: (report: AlertDigestReport) => void;
}>;

/** The `alert-digest` job: yesterday's digests, checked hourly by default and made once per account and day. */
export function createAlertDigest(options: AlertDigestOptions) {
  const handler: NonNullable<Handlers['alert-digest']> = async () => {
    const { batch, max_lines } = options.settings();
    options.onReport(await sendDigests(options.db, new Date(options.now()), batch, max_lines));
  };
  return {
    handler,
    schedule: () => options.queues.schedule('alert-digest', { tick: 0 }, options.settings().tick_s * 1000),
  };
}
