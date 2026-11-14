import type { DB } from '@invictus/db';
import type { Kysely, Transaction } from 'kysely';
import { sql } from 'kysely';

export type QuietHours = Readonly<{ from: string; to: string; timeZone: string }>;

/** What a notification needs of the rule it is for. */
export type NotifiedRule = Readonly<{
  id: string;
  principal_id: string;
  kind: string;
  subject: string | null;
  delivery: {
    channels?: readonly string[];
    cooldownSeconds?: number;
    quietHours?: QuietHours | null;
    digest?: string;
  };
}>;

/** Whether `now` falls in the quiet hours of the rule, in the zone they are written in; the end is exclusive. */
export function inQuietHours(quiet: QuietHours | null | undefined, now: Date): boolean {
  if (!quiet) return false;
  let clock: string;
  try {
    clock = new Intl.DateTimeFormat('en-GB', {
      timeZone: quiet.timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(now);
  } catch {
    return false;
  }
  return quiet.from <= quiet.to ? clock >= quiet.from && clock < quiet.to : clock >= quiet.from || clock < quiet.to;
}

/**
 * Stores the inbox notification of a rule and, when the rule asks for Telegram, a pending delivery of it, outside its
 * quiet hours and without a daily digest (the digest job is not built, so such a rule reaches the inbox only), and
 * stamps the rule's `last_fired_at`. Returns the notification's id, or undefined when a unique key of the notification
 * (the session of a sign-in) made it a repeat that was already stored.
 */
export async function storeNotification(
  trx: Transaction<DB> | Kysely<DB>,
  rule: NotifiedRule,
  note: Readonly<{ title: string; href: string; payload: Readonly<Record<string, string>> }>,
  now: Date,
): Promise<string | undefined> {
  const made = await sql<{ id: string }>`
    INSERT INTO alert.notifications (principal_id, rule_id, kind, subject, title, href, payload, created_at)
    VALUES (${rule.principal_id}, ${rule.id}, ${rule.kind}, ${rule.subject}, ${note.title}, ${note.href},
      ${JSON.stringify(note.payload)}::jsonb, ${now})
    ON CONFLICT DO NOTHING
    RETURNING id`.execute(trx);
  const id = made.rows[0]?.id;
  if (!id) return undefined;
  if (
    rule.delivery.channels?.includes('telegram') === true &&
    rule.delivery.digest !== 'daily' &&
    !inQuietHours(rule.delivery.quietHours, now)
  )
    await sql`
      INSERT INTO alert.deliveries (principal_id, notification_id, channel, status, message)
      VALUES (${rule.principal_id}, ${id}, 'telegram', 'pending',
        ${JSON.stringify({ kind: 'alert', text: note.title, href: note.href })}::jsonb)
      ON CONFLICT (notification_id, channel) DO NOTHING`.execute(trx);
  await sql`UPDATE alert.rules SET last_fired_at = ${now} WHERE id = ${rule.id}`.execute(trx);
  return id;
}
