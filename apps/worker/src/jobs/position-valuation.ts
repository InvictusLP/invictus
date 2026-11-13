import type { DB } from '@invictus/db';
import { amount0Delta, amount1Delta, inRange, tickToSqrtPrice } from '@invictus/protocols';
import { type Kysely, sql } from 'kysely';
import type { Handlers, Queues } from '../queues.ts';

type ValuationSettings = Readonly<{ tick_s: number; batch: number }>;

/** The token amounts, in base units, that `liquidity` covers between the range's ends at the pool's sqrt price. */
export function positionAmounts(
  sqrtPrice: bigint,
  tickLower: number,
  tickUpper: number,
  liquidity: bigint,
): { amount0: bigint; amount1: bigint } {
  const lower = tickToSqrtPrice(tickLower);
  const upper = tickToSqrtPrice(tickUpper);
  if (sqrtPrice <= lower) return { amount0: amount0Delta(lower, upper, liquidity, false), amount1: 0n };
  if (sqrtPrice >= upper) return { amount0: 0n, amount1: amount1Delta(lower, upper, liquidity, false) };
  return {
    amount0: amount0Delta(sqrtPrice, upper, liquidity, false),
    amount1: amount1Delta(lower, sqrtPrice, liquidity, false),
  };
}

type PriceState = 'exact' | 'stale' | 'unavailable' | 'disputed';

/**
 * The state of a valuation: only an amount that is held needs a price, a stale price makes the value stale, and a
 * missing, disputed or undecimaled one makes it unavailable, never a zero.
 */
function valueState(
  legs: readonly { amount: bigint; decimals: number | null; price: string | null; state: PriceState | null }[],
): 'exact' | 'stale' | 'unavailable' {
  let result: 'exact' | 'stale' = 'exact';
  for (const { amount, decimals, price, state } of legs) {
    if (amount === 0n) continue;
    if (decimals === null || price === null || state === null || state === 'unavailable' || state === 'disputed')
      return 'unavailable';
    if (state === 'stale') result = 'stale';
  }
  return result;
}

type OpenRow = {
  id: string;
  principal_id: string;
  range_lower: number;
  range_upper: number;
  liquidity: string;
  sqrt_price: string;
  tick: number;
  block_number: string;
  d0: number | null;
  d1: number | null;
  p0: string | null;
  s0: PriceState | null;
  p1: string | null;
  s1: PriceState | null;
};

export type ValuationReport = { valued: number; skipped: number; dropped: number };

/**
 * Values the open holdings of Uniswap-style tick positions from the stored pool state and prices, `batch` at a time in
 * the order of their ids, one statement per page. A holding whose range or amounts cannot be read is counted and left
 * as it was. The rows of closed holdings go. A second run writes the same rows with a later `as_of`.
 */
export async function valueOpenHoldings(db: Kysely<DB>, now: Date, batch: number): Promise<ValuationReport> {
  const report: ValuationReport = { valued: 0, skipped: 0, dropped: 0 };
  let after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const { rows } = await sql<OpenRow>`
      SELECT h.id, h.principal_id, p.range_lower, p.range_upper, p.liquidity::text AS liquidity,
        ps.sqrt_price::text AS sqrt_price, ps.tick, ps.block_number::text AS block_number,
        t0.decimals AS d0, t1.decimals AS d1, pr0.price_usd::text AS p0, pr0.state AS s0,
        pr1.price_usd::text AS p1, pr1.state AS s1
      FROM portfolio.holdings h
      JOIN market.positions p ON p.position_id = h.position_id
      JOIN market.pools pl ON pl.pool_id = p.pool_id
      JOIN dex.variants v ON v.variant_id = pl.variant_id
        AND v.family = 'tick' AND v.vm = 'evm' AND v.position_model = 'nft'
      JOIN market.pool_state ps ON ps.pool_id = pl.pool_id
      JOIN asset.tokens t0 ON t0.token_id = pl.token0_id
      JOIN asset.tokens t1 ON t1.token_id = pl.token1_id
      LEFT JOIN asset.prices pr0 ON pr0.token_id = pl.token0_id
      LEFT JOIN asset.prices pr1 ON pr1.token_id = pl.token1_id
      WHERE h.status = 'open' AND p.status = 'open' AND h.id > ${after}::uuid
        AND p.range_lower IS NOT NULL AND p.range_upper IS NOT NULL AND p.liquidity IS NOT NULL
        AND ps.sqrt_price IS NOT NULL AND ps.tick IS NOT NULL
      ORDER BY h.id LIMIT ${batch}`.execute(db);
    const out: (OpenRow & { a0: bigint; a1: bigint; state: string })[] = [];
    for (const row of rows) {
      try {
        const { amount0, amount1 } = positionAmounts(
          BigInt(row.sqrt_price),
          row.range_lower,
          row.range_upper,
          BigInt(row.liquidity),
        );
        const state = valueState([
          { amount: amount0, decimals: row.d0, price: row.p0, state: row.s0 },
          { amount: amount1, decimals: row.d1, price: row.p1, state: row.s1 },
        ]);
        out.push({ ...row, a0: amount0, a1: amount1, state });
      } catch {
        report.skipped += 1;
      }
    }
    if (out.length > 0) {
      await sql`
        INSERT INTO portfolio.valuations
          (holding_id, principal_id, amount0, amount1, pool_tick, in_range, value_usd, value_state, block_number, as_of)
        SELECT id, principal_id, a0, a1, tick, in_range,
          CASE WHEN state = 'unavailable' THEN NULL
            ELSE a0 / 10::numeric ^ coalesce(d0, 0) * coalesce(p0, 0) + a1 / 10::numeric ^ coalesce(d1, 0) * coalesce(p1, 0) END,
          state, block_number, ${now}
        FROM unnest(
          ${out.map((r) => r.id)}::uuid[], ${out.map((r) => r.principal_id)}::uuid[],
          ${out.map((r) => r.a0.toString())}::numeric[], ${out.map((r) => r.a1.toString())}::numeric[],
          ${out.map((r) => r.tick)}::int[],
          ${out.map((r) => inRange(r.tick, r.range_lower, r.range_upper))}::boolean[],
          ${out.map((r) => r.state)}::text[], ${out.map((r) => r.block_number)}::bigint[],
          ${out.map((r) => r.d0)}::int[], ${out.map((r) => r.d1)}::int[],
          ${out.map((r) => r.p0)}::numeric[], ${out.map((r) => r.p1)}::numeric[]
        ) AS x(id, principal_id, a0, a1, tick, in_range, state, block_number, d0, d1, p0, p1)
        ON CONFLICT (holding_id) DO UPDATE SET amount0 = excluded.amount0, amount1 = excluded.amount1,
          pool_tick = excluded.pool_tick, in_range = excluded.in_range, value_usd = excluded.value_usd,
          value_state = excluded.value_state, block_number = excluded.block_number, as_of = excluded.as_of`.execute(db);
      report.valued += out.length;
    }
    const last = rows.at(-1);
    if (!last || rows.length < batch) break;
    after = last.id;
  }
  const dropped = await sql`
    DELETE FROM portfolio.valuations v USING portfolio.holdings h
    WHERE h.id = v.holding_id AND h.status = 'closed'`.execute(db);
  report.dropped = Number(dropped.numAffectedRows ?? 0n);
  return report;
}

export type PositionValuationOptions = Readonly<{
  db: Kysely<DB>;
  queues: Queues;
  settings: () => ValuationSettings;
  now: () => number;
  onReport: (report: ValuationReport) => void;
}>;

/** The `position-valuation` job: what each open holding is worth now, once a minute by default. */
export function createPositionValuation(options: PositionValuationOptions) {
  const handler: NonNullable<Handlers['position-valuation']> = async () => {
    options.onReport(await valueOpenHoldings(options.db, new Date(options.now()), options.settings().batch));
  };
  return {
    handler,
    schedule: () => options.queues.schedule('position-valuation', { tick: 0 }, options.settings().tick_s * 1000),
  };
}
