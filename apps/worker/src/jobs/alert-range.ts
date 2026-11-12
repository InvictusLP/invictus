import { CHAIN_SLUGS, type ChainSlug, chainIdOf } from '@invictus/core';
import type { DB } from '@invictus/db';
import { type Kysely, sql } from 'kysely';
import type { Handlers, Queues } from '../queues.ts';

type RangeSettings = Readonly<{ tick_s: number; batch: number }>;

type Rule = {
  id: string;
  principal_id: string;
  kind: 'out-of-range' | 'back-in-range' | 'near-edge';
  threshold: string | null;
  subject: string;
  delivery: { channels?: readonly string[]; cooldownSeconds?: number; quietHours?: QuietHours | null; digest?: string };
  last_fired: string | null;
  muted: boolean;
};
type QuietHours = Readonly<{ from: string; to: string; timeZone: string }>;

export type AlertRangeReport = Readonly<{ rules: number; unresolved: number; crossings: number; notified: number }>;

const TITLE = {
  'out-of-range': 'A position left its range',
  'back-in-range': 'A position is back in its range',
  'near-edge': 'A position is near the edge of its range',
} as const;
const HREF = '/positions';

/**
 * The stored identity of the position a `position:` subject names: `chain:protocol:variant:deployment:pool:token`,
 * where the pool is `0x` hex and the token the position token's number in decimal. Anything else is not a tick
 * position on an EVM chain and has no valuation to read, so the rule stays silent.
 */
export function parsePositionSubject(subject: string) {
  const found = /^position:([a-z0-9-]+):([^:]+):([^:]+):([^:]+):0x([0-9a-f]{1,64}):(\d{1,78})$/.exec(subject);
  if (!found) return undefined;
  const [, slug = '', protocol = '', variant = '', deployment = '', poolHex = '', token = ''] = found;
  if (!(CHAIN_SLUGS as readonly string[]).includes(slug)) return undefined;
  const caip2 = chainIdOf(slug as ChainSlug);
  if (!caip2.startsWith('eip155:')) return undefined;
  const id = BigInt(token).toString(16);
  return { caip2, protocol, variant, deployment, poolHex, refHex: id.length % 2 === 0 ? id : `0${id}` };
}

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
 * One pass over the enabled out-of-range, back-in-range and near-edge rules, `batch` to a page in the order of their
 * ids, each page in one transaction. The pass reads from `portfolio.valuations` whether each rule's condition holds
 * (out of range; in range; in range within `thresholdPercent` of the range's width from an end), keeps that per rule in
 * `alert.range_state` and, when it turns from not holding to holding, stores the notification
 * the rule's kind asks for (in the inbox, and for Telegram when asked, outside quiet hours and without a daily digest) and
 * stamps `last_fired_at`. The first look at a rule stores a baseline and says nothing; a rule within its cooldown or
 * muted keeps its baseline moving but says nothing. The state moves in the same statement that finds the crossing, so
 * a repeat of the pass, or a second one at once, notifies once.
 */
export async function evaluateRangeAlerts(db: Kysely<DB>, now: Date, batch: number): Promise<AlertRangeReport> {
  const report = { rules: 0, unresolved: 0, crossings: 0, notified: 0 };
  let after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const page = await db.transaction().execute(async (trx) => {
      const { rows: rules } = await sql<Rule>`
        SELECT r.id, r.principal_id, r.kind, r.subject, r.delivery, r.condition->>'thresholdPercent' AS threshold,
          extract(epoch FROM r.last_fired_at)::bigint::text AS last_fired,
          coalesce(r.muted_until > ${now}, false) AS muted
        FROM alert.rules r
        WHERE r.enabled AND r.deleted_at IS NULL AND r.kind IN ('out-of-range', 'back-in-range', 'near-edge')
          AND r.subject LIKE 'position:%' AND r.id > ${after}::uuid
        ORDER BY r.id LIMIT ${batch}`.execute(trx);
      const targets = rules.flatMap((rule) => {
        const parsed = parsePositionSubject(rule.subject);
        return parsed ? [{ rule, ...parsed }] : [];
      });
      const out = { rules: rules.length, unresolved: rules.length - targets.length, crossings: 0, notified: 0 };
      if (targets.length > 0) {
        const { rows: moved } = await sql<{ rule_id: string }>`
          WITH looked AS (
            SELECT x.rule_id, x.principal_id,
              CASE x.kind
                WHEN 'out-of-range' THEN NOT va.in_range
                WHEN 'back-in-range' THEN va.in_range
                ELSE va.in_range AND x.threshold IS NOT NULL
                  AND least(va.pool_tick - p.range_lower, p.range_upper - va.pool_tick)::numeric * 100
                    <= x.threshold::numeric * (p.range_upper - p.range_lower)
              END AS holds
            FROM unnest(
              ${targets.map((t) => t.rule.id)}::uuid[], ${targets.map((t) => t.rule.principal_id)}::uuid[],
              ${targets.map((t) => t.caip2)}::text[], ${targets.map((t) => t.protocol)}::text[],
              ${targets.map((t) => t.variant)}::text[], ${targets.map((t) => t.deployment)}::text[],
              ${targets.map((t) => t.poolHex)}::text[], ${targets.map((t) => t.refHex)}::text[],
              ${targets.map((t) => t.rule.kind)}::text[], ${targets.map((t) => t.rule.threshold)}::text[]
            ) AS x(rule_id, principal_id, caip2, protocol, variant, deployment, pool_hex, ref_hex, kind, threshold)
            JOIN network.chains ch ON ch.caip2 = x.caip2
            JOIN dex.protocols pr ON pr.slug = x.protocol
            JOIN dex.variants v ON v.protocol_id = pr.protocol_id AND v.slug = x.variant
            JOIN dex.deployments d ON d.chain_no = ch.chain_no AND d.variant_id = v.variant_id AND d.slug = x.deployment
            JOIN market.pools pl ON pl.deployment_id = d.deployment_id AND pl.pool_ref = decode(lpad(x.pool_hex, 40, '0'), 'hex')
            JOIN market.positions p ON p.pool_id = pl.pool_id AND p.position_ref = decode(x.ref_hex, 'hex')
            JOIN portfolio.holdings h ON h.position_id = p.position_id AND h.principal_id = x.principal_id
              AND h.status = 'open'
            JOIN portfolio.valuations va ON va.holding_id = h.id
          ),
          upserted AS (
            INSERT INTO alert.range_state (rule_id, principal_id, holds, as_of)
            SELECT rule_id, principal_id, holds, ${now} FROM looked
            ON CONFLICT (rule_id) DO UPDATE SET holds = excluded.holds, as_of = excluded.as_of
              WHERE alert.range_state.holds IS DISTINCT FROM excluded.holds
            RETURNING rule_id, holds, (xmax = 0) AS baseline
          )
          SELECT rule_id FROM upserted WHERE holds AND NOT baseline`.execute(trx);
        out.crossings = moved.length;
        const byRule = new Map(targets.map((t) => [t.rule.id, t.rule]));
        for (const { rule_id } of moved) {
          const rule = byRule.get(rule_id);
          if (!rule || rule.muted) continue;
          const cooldown = rule.delivery.cooldownSeconds ?? 0;
          if (rule.last_fired !== null && now.getTime() / 1000 < Number(rule.last_fired) + cooldown) continue;
          const made = await sql<{ id: string }>`
            INSERT INTO alert.notifications (principal_id, rule_id, kind, subject, title, href, created_at)
            VALUES (${rule.principal_id}, ${rule.id}, ${rule.kind}, ${rule.subject}, ${TITLE[rule.kind]}, ${HREF}, ${now})
            RETURNING id`.execute(trx);
          const note = made.rows[0];
          const telegram =
            rule.delivery.channels?.includes('telegram') === true &&
            rule.delivery.digest !== 'daily' &&
            !inQuietHours(rule.delivery.quietHours, now);
          if (note && telegram)
            await sql`
              INSERT INTO alert.deliveries (principal_id, notification_id, channel, status, message)
              VALUES (${rule.principal_id}, ${note.id}, 'telegram', 'pending',
                ${JSON.stringify({ kind: 'alert', text: TITLE[rule.kind], href: HREF })}::jsonb)
              ON CONFLICT (notification_id, channel) DO NOTHING`.execute(trx);
          await sql`UPDATE alert.rules SET last_fired_at = ${now} WHERE id = ${rule.id}`.execute(trx);
          out.notified += 1;
        }
      }
      return { out, last: rules.at(-1)?.id, size: rules.length };
    });
    report.rules += page.out.rules;
    report.unresolved += page.out.unresolved;
    report.crossings += page.out.crossings;
    report.notified += page.out.notified;
    if (!page.last || page.size < batch) break;
    after = page.last;
  }
  return report;
}

export type AlertRangeOptions = Readonly<{
  db: Kysely<DB>;
  queues: Queues;
  settings: () => RangeSettings;
  now: () => number;
  onReport: (report: AlertRangeReport) => void;
}>;

/** The `alert-range` job: range alerts of the open positions, once a minute by default. */
export function createAlertRange(options: AlertRangeOptions) {
  const handler: NonNullable<Handlers['alert-range']> = async () => {
    options.onReport(await evaluateRangeAlerts(options.db, new Date(options.now()), options.settings().batch));
  };
  return {
    handler,
    schedule: () => options.queues.schedule('alert-range', { tick: 0 }, options.settings().tick_s * 1000),
  };
}
