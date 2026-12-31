import { CHAIN_SLUGS, type ChainSlug, chainIdOf } from '@invictus/core';
import type { DB } from '@invictus/db';
import { type Kysely, sql } from 'kysely';
import type { Handlers, Queues } from '../queues.ts';
import { type NotifiedRule, storeNotification } from './alert-notify.ts';

type RangeSettings = Readonly<{ tick_s: number; batch: number; stale_s: number }>;

type Rule = {
  id: string;
  principal_id: string;
  kind: 'out-of-range' | 'back-in-range' | 'near-edge' | 'source-stale';
  threshold: string | null;
  subject: string;
  delivery: NotifiedRule['delivery'];
  last_fired: string | null;
  muted: boolean;
};

export type AlertRangeReport = Readonly<{ rules: number; unresolved: number; crossings: number; notified: number }>;

const TITLE = {
  'out-of-range': 'A position left its range',
  'back-in-range': 'A position is back in its range',
  'near-edge': 'A position is near the edge of its range',
  'source-stale': 'The data of a pool you watch is stale',
} as const;
const HREF = { position: '/positions', pool: '/discover' } as const;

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

/**
 * The stored identity of the pool a `pool:` subject names: `chain:protocol:variant:deployment:pool`, the pool `0x` hex
 * on an EVM chain; anything else is not a pool this pass can read and the rule stays silent.
 */
export function parsePoolSubject(subject: string) {
  const found = /^pool:([a-z0-9-]+):([^:]+):([^:]+):([^:]+):0x([0-9a-f]{1,64})$/.exec(subject);
  if (!found) return undefined;
  const [, slug = '', protocol = '', variant = '', deployment = '', poolHex = ''] = found;
  if (!(CHAIN_SLUGS as readonly string[]).includes(slug)) return undefined;
  const caip2 = chainIdOf(slug as ChainSlug);
  return caip2.startsWith('eip155:') ? { caip2, protocol, variant, deployment, poolHex } : undefined;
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
export async function evaluateRangeAlerts(
  db: Kysely<DB>,
  now: Date,
  batch: number,
  staleSeconds: number,
): Promise<AlertRangeReport> {
  const report = { rules: 0, unresolved: 0, crossings: 0, notified: 0 };
  let after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const page = await db.transaction().execute(async (trx) => {
      const { rows: rules } = await sql<Rule>`
        SELECT r.id, r.principal_id, r.kind, r.subject, r.delivery, r.condition->>'thresholdPercent' AS threshold,
          extract(epoch FROM r.last_fired_at)::bigint::text AS last_fired,
          coalesce(r.muted_until > ${now}, false) AS muted
        FROM alert.rules r
        WHERE r.enabled AND r.deleted_at IS NULL
          AND r.kind IN ('out-of-range', 'back-in-range', 'near-edge', 'source-stale')
          AND (r.subject LIKE 'position:%' OR r.subject LIKE 'pool:%') AND r.id > ${after}::uuid
        ORDER BY r.id LIMIT ${batch}`.execute(trx);
      const positions = rules.flatMap((rule) => {
        const parsed = rule.kind === 'source-stale' ? undefined : parsePositionSubject(rule.subject);
        return parsed ? [{ rule, ...parsed }] : [];
      });
      const pools = rules.flatMap((rule) => {
        const parsed = rule.kind === 'source-stale' ? parsePoolSubject(rule.subject) : undefined;
        return parsed ? [{ rule, ...parsed }] : [];
      });
      const out = {
        rules: rules.length,
        unresolved: rules.length - positions.length - pools.length,
        crossings: 0,
        notified: 0,
      };
      const looked = [
        ...(positions.length > 0 ? (await lookPositions(trx, positions)).rows : []),
        ...(pools.length > 0 ? (await lookPools(trx, pools, now, staleSeconds)).rows : []),
      ];
      if (looked.length > 0) {
        // The state moves in this one statement: only the pass that changes a row sees it begin to hold.
        const { rows: moved } = await sql<{ rule_id: string }>`
          WITH upserted AS (
            INSERT INTO alert.range_state (rule_id, principal_id, holds, as_of)
            SELECT * FROM unnest(
              ${looked.map((l) => l.rule_id)}::uuid[], ${looked.map((l) => l.principal_id)}::uuid[],
              ${looked.map((l) => l.holds)}::boolean[], ${looked.map(() => now)}::timestamptz[])
            ON CONFLICT (rule_id) DO UPDATE SET holds = excluded.holds, as_of = excluded.as_of
              WHERE alert.range_state.holds IS DISTINCT FROM excluded.holds
            RETURNING rule_id, holds, (xmax = 0) AS baseline
          )
          SELECT rule_id FROM upserted WHERE holds AND NOT baseline`.execute(trx);
        out.crossings = moved.length;
        const byRule = new Map([...positions, ...pools].map((t) => [t.rule.id, t.rule]));
        for (const { rule_id } of moved) {
          const rule = byRule.get(rule_id);
          if (!rule || rule.muted) continue;
          const cooldown = rule.delivery.cooldownSeconds ?? 0;
          if (rule.last_fired !== null && now.getTime() / 1000 < Number(rule.last_fired) + cooldown) continue;
          const href = rule.kind === 'source-stale' ? HREF.pool : HREF.position;
          await storeNotification(trx, rule, { title: TITLE[rule.kind], href, payload: {} }, now);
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

type Looked = { rule_id: string; principal_id: string; holds: boolean };
type Db = Parameters<Parameters<ReturnType<Kysely<DB>['transaction']>['execute']>[0]>[0];

/** Whether each position rule's condition holds, from the open holding's stored valuation. */
const lookPositions = (trx: Db, targets: readonly (ReturnType<typeof parsePositionSubject> & { rule: Rule })[]) =>
  sql<Looked>`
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
  JOIN portfolio.holdings h ON h.position_id = p.position_id AND h.principal_id = x.principal_id AND h.status = 'open'
  JOIN portfolio.valuations va ON va.holding_id = h.id
  JOIN wallet.wallets own ON own.id = h.wallet_id
  JOIN wallet.wallets w ON w.principal_id = own.principal_id AND w.vm = own.vm AND w.address = own.address
    AND w.removed_at IS NULL
  LEFT JOIN dex.contracts m ON m.deployment_id = d.deployment_id AND m.role = 'position_manager'
  LEFT JOIN asset.tokens a ON a.token_id = pl.token0_id
  LEFT JOIN asset.tokens b ON b.token_id = pl.token1_id
  LEFT JOIN market.pool_cards c ON c.pool_id = pl.pool_id
  WHERE (p.custody <> 'wallet' OR p.position_model <> 'nft' OR (
    p.status = 'open' AND ch.enabled AND w.vm = 'evm' AND w.address = p.owner AND p.liquidity IS NOT NULL
    AND (p.liquidity <> 0 OR (va.amount0 = 0 AND va.amount1 = 0))
    AND va.in_range = (p.range_lower <= va.pool_tick AND va.pool_tick < p.range_upper)
    AND a.symbol <> '' AND a.name <> '' AND a.decimals IS NOT NULL
    AND b.symbol <> '' AND b.name <> '' AND b.decimals IS NOT NULL
    AND c.chain_no = pl.chain_no AND c.variant_id = pl.variant_id AND c.protocol_id = pr.protocol_id
    AND (c.base_token_id, c.quote_token_id) IN ((pl.token0_id, pl.token1_id), (pl.token1_id, pl.token0_id))))
    AND NOT EXISTS (
      SELECT 1 FROM market.positions other JOIN market.pools op ON op.pool_id = other.pool_id
      LEFT JOIN dex.contracts om ON om.deployment_id = op.deployment_id AND om.role = 'position_manager'
      WHERE p.custody = 'wallet' AND p.position_model = 'nft'
        AND other.chain_no = p.chain_no AND other.position_model = 'nft' AND other.position_id <> p.position_id
        AND ltrim(other.position_ref, decode('00','hex')) = ltrim(p.position_ref, decode('00','hex'))
        AND (op.deployment_id = d.deployment_id OR om.address = m.address) IS NOT FALSE
        AND (
          (other.status = 'open' AND (op.deployment_id = d.deployment_id OR om.address = m.address))
          OR (other.status = 'open' AND other.liquidity IS DISTINCT FROM 0 AND EXISTS (
            SELECT 1 FROM wallet.wallets ow WHERE ow.principal_id = x.principal_id AND ow.vm = 'evm'
              AND ow.address = other.owner AND ow.removed_at IS NULL))
          OR EXISTS (
            SELECT 1 FROM portfolio.holdings oh JOIN wallet.wallets ow ON ow.id = oh.wallet_id
            JOIN wallet.wallets active ON active.principal_id = ow.principal_id AND active.vm = ow.vm
              AND active.address = ow.address AND active.removed_at IS NULL
            WHERE oh.position_id = other.position_id AND oh.principal_id = x.principal_id AND oh.status = 'open'))
    )`.execute(trx);

/**
 * Whether each pool rule's condition holds: the pool's chain head was last refreshed more than `staleSeconds` ago.
 * A chain with no head row has nothing to judge and the rule stays unevaluated.
 */
const lookPools = (
  trx: Db,
  targets: readonly (ReturnType<typeof parsePoolSubject> & { rule: Rule })[],
  now: Date,
  staleSeconds: number,
) =>
  sql<Looked>`
  SELECT x.rule_id, x.principal_id, h.updated_at < ${new Date(now.getTime() - staleSeconds * 1000)} AS holds
  FROM unnest(
    ${targets.map((t) => t.rule.id)}::uuid[], ${targets.map((t) => t.rule.principal_id)}::uuid[],
    ${targets.map((t) => t.caip2)}::text[], ${targets.map((t) => t.protocol)}::text[],
    ${targets.map((t) => t.variant)}::text[], ${targets.map((t) => t.deployment)}::text[],
    ${targets.map((t) => t.poolHex)}::text[]
  ) AS x(rule_id, principal_id, caip2, protocol, variant, deployment, pool_hex)
  JOIN network.chains ch ON ch.caip2 = x.caip2
  JOIN dex.protocols pr ON pr.slug = x.protocol
  JOIN dex.variants v ON v.protocol_id = pr.protocol_id AND v.slug = x.variant
  JOIN dex.deployments d ON d.chain_no = ch.chain_no AND d.variant_id = v.variant_id AND d.slug = x.deployment
  JOIN market.pools pl ON pl.deployment_id = d.deployment_id AND pl.pool_ref = decode(lpad(x.pool_hex, 40, '0'), 'hex')
  JOIN network.heads h ON h.chain_no = pl.chain_no`.execute(trx);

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
    options.onReport(
      await evaluateRangeAlerts(
        options.db,
        new Date(options.now()),
        options.settings().batch,
        options.settings().stale_s,
      ),
    );
  };
  return {
    handler,
    schedule: () => options.queues.schedule('alert-range', { tick: 0 }, options.settings().tick_s * 1000),
  };
}
