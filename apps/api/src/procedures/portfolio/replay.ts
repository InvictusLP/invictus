import { decimal, type Measured, unixSeconds } from '@invictus/contracts';
import { z } from 'zod';
import { handler } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { parsePositionId } from '../../reads/portfolio.ts';

const NOT_FOUND = () => new AppError(404, 'not_found', 'No such closed position');

// The account's latest closed holding of the position the id names, with its stored replay.
const READ = `
SELECT h.id::text AS holding_id, r.prices::text[] AS prices, r.lead, r.candles, r.pnl_usd::text[] AS pnl,
  r.range_low::text AS range_low, r.range_high::text AS range_high, extract(epoch FROM r.as_of)::bigint AS as_of
FROM portfolio.holdings h
JOIN market.positions pos ON pos.position_id = h.position_id
JOIN market.pools p ON p.pool_id = pos.pool_id
JOIN network.chains ch ON ch.chain_no = p.chain_no AND ch.enabled
JOIN dex.deployments d ON d.deployment_id = p.deployment_id
JOIN dex.variants v ON v.variant_id = p.variant_id
JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id
JOIN portfolio.replays r ON r.holding_id = h.id
WHERE h.status = 'closed' AND ch.caip2 = $1 AND pr.slug = $2 AND v.slug = $3 AND d.slug = $4 AND p.pool_ref = $5
  AND pos.position_ref = $6
ORDER BY h.closed_at DESC, h.id DESC LIMIT 1`;

// What the position added and claimed, by the time it happened. Only an exactly valued row is an event.
const EVENTS = `
SELECT kind, extract(epoch FROM occurred_at)::bigint AS at, abs(value_usd)::text AS usd FROM portfolio.ledger
WHERE holding_id = $1 AND kind IN ('add', 'claim') AND value_state = 'exact' ORDER BY occurred_at, id LIMIT 200`;

// The stored candles: an object holding up to 96 hourly candles, since a stored `doc` is always an object.
const stored = z.strictObject({
  candles: z
    .array(z.strictObject({ at: unixSeconds, open: decimal, high: decimal, low: decimal, close: decimal }))
    .max(96),
});

/**
 * A closed position replayed from the replay stored at its close: the pool's candles around the time it was open, the
 * position's net result at each close, its range, and the exactly valued adds and claims placed on the candle that
 * holds them (the first 32). A position with no stored replay is 404: nothing is made up for it.
 */
export const getPositionReplay = handler('getPositionReplay', async (_ctx, { path }, call) => {
  const ref = parsePositionId(path.id);
  if (!ref) throw NOT_FOUND();
  const read = await call.db(call.principal(), async (client) => {
    const row = (
      await client.query<{
        holding_id: string;
        prices: string[];
        lead: number;
        candles: unknown;
        pnl: (string | null)[] | null;
        range_low: string | null;
        range_high: string | null;
        as_of: string | null;
      }>(READ, [ref.caip2, ref.protocol, ref.variant, ref.deployment, ref.poolRef, ref.positionRef])
    ).rows[0];
    if (!row) return undefined;
    const events = (await client.query<{ kind: 'add' | 'claim'; at: string; usd: string }>(EVENTS, [row.holding_id]))
      .rows;
    return { row, events };
  });
  const row = read?.row;
  // A stored replay that does not parse is a defect, not a missing one: it fails loudly (500).
  const candles = row?.candles == null ? undefined : stored.parse(row.candles).candles;
  const pnl = row?.pnl;
  if (!read || !row || !candles || candles.length < 2 || !pnl || pnl.length !== candles.length) throw NOT_FOUND();
  const { range_low: rangeLow, range_high: rangeHigh, as_of: storedAt } = row;
  if (rangeLow === null || rangeHigh === null || storedAt === null) throw NOT_FOUND();
  const asOf = Number(storedAt);
  return {
    id: path.id,
    prices: row.prices,
    lead: row.lead,
    rangeLow,
    rangeHigh,
    candles,
    // Null before the position was opened (the lead), measured after; a missing figure after it is unavailable.
    pnlUsd: pnl.map((value, i): Measured<string> | null =>
      i < row.lead
        ? null
        : value === null
          ? { status: 'unavailable', reason: 'the result is not valued at this candle' }
          : { status: 'exact', value, observedAt: asOf },
    ),
    events: read.events
      .flatMap((event) => {
        // The last candle that began at or before the event.
        let index = -1;
        for (const [i, candle] of candles.entries()) if (candle.at <= Number(event.at)) index = i;
        return index < 0 ? [] : [{ candle: index, kind: event.kind, usd: event.usd }];
      })
      .slice(0, 32),
    asOf,
  };
});
