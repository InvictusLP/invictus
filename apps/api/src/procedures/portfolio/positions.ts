import type { Measured, OpenPosition } from '@invictus/contracts';
import {
  createRatio,
  divideRatios,
  formatRatio,
  multiplyRatios,
  parseRatio,
  type Ratio,
  subtractRatios,
} from '@invictus/core';
import { tickToPrice } from '@invictus/protocols';
import { handler } from '../../http/bind.ts';
import { missing } from '../../reads/figure.ts';
import { poolRefs, positionIdOf, storedUsd } from '../../reads/portfolio.ts';
import { accountWalletOf, type WalletRow } from '../../reads/wallet.ts';

const MAX_POSITIONS = 100;
const USD_PLACES = 6;

type Side = 'token0' | 'token1';
type PriceState = 'exact' | 'stale' | 'unavailable' | 'disputed';

type Row = WalletRow & {
  id: string;
  opened: string;
  capital: string | null;
  pool_id: string;
  caip2: string;
  protocol: string;
  variant: string;
  deployment: string;
  pool_ref: Buffer;
  position_ref: Buffer;
  range_lower: number;
  range_upper: number;
  amount0: string;
  amount1: string;
  pool_tick: number;
  in_range: boolean;
  value: string | null;
  value_state: 'exact' | 'stale' | 'unavailable';
  valued_at: string;
  base_side: Side;
  d0: number | null;
  d1: number | null;
  p0: string | null;
  s0: PriceState | null;
  at0: string | null;
  p1: string | null;
  s1: PriceState | null;
  at1: string | null;
};

// The account's open holdings with a stored valuation, largest deposit first (unvalued deposits last). A holding the
// worker has not valued yet has no row and is not listed. Row-level security keeps it to the account's own rows.
const OPEN = `
SELECT h.id::text, extract(epoch FROM h.opened_at)::bigint::text AS opened, h.capital_usd::text AS capital,
  p.pool_id::text, ch.caip2, pr.slug AS protocol, v.slug AS variant, d.slug AS deployment, pl.pool_ref, p.position_ref,
  p.range_lower, p.range_upper, va.amount0::text, va.amount1::text, va.pool_tick, va.in_range,
  va.value_usd::text AS value, va.value_state, extract(epoch FROM va.as_of)::bigint::text AS valued_at,
  CASE WHEN c.base_token_id = pl.token0_id THEN 'token0' ELSE 'token1' END AS base_side,
  t0.decimals AS d0, t1.decimals AS d1,
  pr0.price_usd::text AS p0, pr0.state AS s0, extract(epoch FROM pr0.observed_at)::bigint::text AS at0,
  pr1.price_usd::text AS p1, pr1.state AS s1, extract(epoch FROM pr1.observed_at)::bigint::text AS at1,
  w.vm, w.address, w.kind, w.label, w.privy_wallet_id
FROM portfolio.holdings h
JOIN portfolio.valuations va ON va.holding_id = h.id
JOIN market.positions p ON p.position_id = h.position_id
JOIN market.pools pl ON pl.pool_id = p.pool_id
JOIN market.pool_cards c ON c.pool_id = pl.pool_id
JOIN network.chains ch ON ch.chain_no = pl.chain_no
JOIN dex.deployments d ON d.deployment_id = pl.deployment_id
JOIN dex.variants v ON v.variant_id = pl.variant_id
JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id
JOIN wallet.wallets w ON w.id = h.wallet_id
JOIN asset.tokens t0 ON t0.token_id = pl.token0_id
JOIN asset.tokens t1 ON t1.token_id = pl.token1_id
LEFT JOIN asset.prices pr0 ON pr0.token_id = pl.token0_id
LEFT JOIN asset.prices pr1 ON pr1.token_id = pl.token1_id
WHERE h.status = 'open'
ORDER BY h.capital_usd DESC NULLS LAST, h.id
LIMIT ${MAX_POSITIONS}`;

/** A figure to `places` decimals toward zero, without trailing zeros. */
const usdText = (ratio: Ratio, places: number) => {
  const text = formatRatio(ratio, places, 'toward-zero');
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
};

/** A stored token price as a ratio, with the oldest time of what it rests on; null when it is not usable. */
function priceOf(price: string | null, state: PriceState | null, at: string | null) {
  if (price === null || at === null || (state !== 'exact' && state !== 'stale')) return null;
  return { ratio: parseRatio(price), state, at: Number(at) };
}

/** A figure's status once it is older than the bound: a stored `exact` past `staleAfter` is `stale`. */
const aged = (status: 'exact' | 'stale', at: number, now: number, staleAfter: number): 'exact' | 'stale' =>
  status === 'stale' || now - at > staleAfter ? 'stale' : 'exact';

export function openPosition(
  row: Row,
  pool: OpenPosition['pool'],
  now: number,
  staleAfter: number,
  nearEdgePercent: number,
  places: number,
): OpenPosition {
  const baseIs0 = row.base_side === 'token0';
  const base = baseIs0 ? priceOf(row.p0, row.s0, row.at0) : priceOf(row.p1, row.s1, row.at1);
  const quote = baseIs0 ? priceOf(row.p1, row.s1, row.at1) : priceOf(row.p0, row.s0, row.at0);
  const valuedAt = Number(row.valued_at);
  const opened = Number(row.opened);

  const valueStatus = aged(row.value_state === 'stale' ? 'stale' : 'exact', valuedAt, now, staleAfter);
  const valueText = row.value === null ? null : usdText(parseRatio(row.value), USD_PLACES);
  const value: Measured<string> =
    valueText === null
      ? missing('a token the position holds has no usable price')
      : { status: valueStatus, value: valueText, observedAt: valuedAt };

  // The range ends in USD per base token: token1 per token0 at the end's tick, turned over when the base is token1.
  const end = (tick: number): Measured<string> => {
    if (row.d0 === null || row.d1 === null) return missing('the token decimals are not stored');
    if (quote === null) return missing('the quote token has no usable price');
    const inQuote = tickToPrice(tick, row.d0, row.d1);
    const perBase = baseIs0 ? inQuote : divideRatios(createRatio(1n, 1n), inQuote);
    return {
      status: aged(quote.state, quote.at, now, staleAfter),
      value: usdText(multiplyRatios(perBase, quote.ratio), places),
      observedAt: quote.at,
    };
  };
  const [low, high] = baseIs0 ? [row.range_lower, row.range_upper] : [row.range_upper, row.range_lower];

  const width = row.range_upper - row.range_lower;
  const edge = Math.min(row.pool_tick - row.range_lower, row.range_upper - row.pool_tick);
  const state = !row.in_range
    ? ('out-of-range' as const)
    : edge * 100 <= width * nearEdgePercent
      ? ('near-edge' as const)
      : ('in-range' as const);

  const deposit = storedUsd(row.capital, opened, 'the deposit is not valued yet');
  const capital = row.capital === null ? null : parseRatio(row.capital);
  const change: Measured<string> =
    valueText === null || capital === null
      ? missing('the value or the deposit is not valued')
      : capital.numerator === 0n
        ? missing('no capital to compare to')
        : {
            status: valueStatus,
            value: usdText(
              multiplyRatios(
                divideRatios(subtractRatios(parseRatio(valueText), capital), capital),
                createRatio(100n, 1n),
              ),
              4,
            ),
            observedAt: valuedAt,
          };

  const [amount0, amount1] = [row.amount0, row.amount1];
  return {
    id: positionIdOf(row),
    pool,
    wallet: accountWalletOf(row).name,
    openedAt: opened,
    state,
    price: base
      ? { status: aged(base.state, base.at, now, staleAfter), value: usdText(base.ratio, places), observedAt: base.at }
      : missing('the base token has no usable price'),
    rangeLow: end(low),
    rangeHigh: end(high),
    valueUsd: value,
    changePercent: change,
    depositUsd: deposit,
    amounts: baseIs0 ? { base: amount0, quote: amount1 } : { base: amount1, quote: amount0 },
    unclaimedUsd: missing('unclaimed fees are not read yet'),
    unclaimed: missing('unclaimed fees are not read yet'),
    aprPercent: missing('the position has no fee history yet'),
    liquidity: { grid: 'ticks', strategy: null, bars: [] },
  };
}

/**
 * The account's open positions, the largest deposit first, up to 100. Each is read from the worker's stored valuation:
 * amounts of both tokens, a value only when every held token had a price, and the range in USD per base token from the
 * ticks. What the ledger and pool state do not hold yet (unclaimed fees, APR, liquidity bars) is `unavailable` with its
 * reason, never zero. `changePercent` is the value against the deposit.
 */
export const listPositions = handler('listPositions', async ({ settings, clock }, _request, call) => {
  const now = Math.floor(clock.now() / 1000);
  const { staleAfterSeconds, candlePlaces } = settings()['api.market'];
  const fresh = { now, staleAfter: staleAfterSeconds };
  const { nearEdgePercent } = settings()['api.portfolio'];
  return call.db(call.principal(), async (client) => {
    const rows = (await client.query<Row>(OPEN)).rows;
    const pools = await poolRefs(client, [...new Set(rows.map((row) => row.pool_id))], fresh);
    const positions = rows.flatMap((row) => {
      const pool = pools.get(row.pool_id);
      return pool ? [openPosition(row, pool, now, staleAfterSeconds, nearEdgePercent, candlePlaces)] : [];
    });
    const asOf = rows.reduce((oldest, row) => Math.min(oldest, Number(row.valued_at)), now);
    return { positions, asOf };
  });
});
