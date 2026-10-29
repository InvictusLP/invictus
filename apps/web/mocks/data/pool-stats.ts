// How a pool of the mock market traded in each window, and who provides its liquidity: the figures of the Overview,
// Token and Metrics tabs of the workstation. A pure function of the pool and the time, as the rest of the market.
import { type PoolStats, STATS_WINDOWS, type StatsWindow } from '@/internal/schemas/public';
import { fixed, lastTrade, type PoolTraits, poolDepth, swapAt, tradesIn, usdPriceAt } from './pool-market.ts';
import { type PoolDefinition, snapshot } from './pools.ts';
import { createRandom } from './random.ts';

const SPAN: Record<StatsWindow, number> = { '5m': 300, '1h': 3600, '24h': 86_400 };
/** The most swaps a window is sampled at: the counts are exact, the sums are scaled up from the sample. */
const SAMPLES = 240;
/** How near the price liquidity must sit to count as active. */
const ACTIVE_REACH = 0.02;

/** A signed figure as an exact decimal string. */
const signed = (value: number, places: number) => `${value < 0 ? '-' : ''}${fixed(Math.abs(value), places)}`;

/** The swaps of one window: the exact count, and the buys, value and net flow of a sample of them, scaled up. */
const tradingIn = (pool: PoolDefinition, from: number, now: number) => {
  const first = Math.ceil(Math.max(from + 1, pool.createdAt) / pool.tradeEvery) * pool.tradeEvery;
  const total = first > now ? 0 : Math.floor((now - first) / pool.tradeEvery) + 1;
  const sample = tradesIn(pool, from + 1, now + 1, SAMPLES).map((time) => swapAt(pool, time));
  const scale = sample.length ? total / sample.length : 0;
  let buys = 0;
  let value = 0;
  let net = 0;
  for (const swap of sample) {
    const usd = swap.valueUsd.status === 'exact' ? Number(swap.valueUsd.value) : 0;
    value += usd;
    if (swap.side === 'buy') buys += 1;
    net += swap.side === 'buy' ? usd : -usd;
  }
  return { total, buys: Math.round(buys * scale), value: value * scale, net: net * scale };
};

/** The pool's trading and its providers at `now`. */
export const poolStats = (pool: PoolDefinition, now: number, traits: PoolTraits): PoolStats => {
  const ok = <T>(value: T) => ({ status: 'exact' as const, value, observedAt: now });
  const row = snapshot(pool, now, '1d');
  const windows = STATS_WINDOWS.map((window) => ({ window, ...tradingIn(pool, now - SPAN[window], now) }));
  // The swaps of the mock are worth more than its list says a day trades; the windows are scaled to the list's day,
  // so the 24h of this tab and the volume of the list are one figure.
  const day = windows[windows.length - 1];
  const factor =
    row.volumeUsd.status === 'exact' && day && day.value > 0 ? Number(row.volumeUsd.value) / day.value : null;
  const priceNow = Number(usdPriceAt(pool, lastTrade(pool, now)));

  // The hourly returns of the last day, for the spread of the price.
  const hours = Array.from({ length: 25 }, (_, index) => now - (24 - index) * 3600).filter(
    (time) => time >= pool.createdAt,
  );
  const returns = hours
    .slice(1)
    .map((time, index) => Math.log(Number(usdPriceAt(pool, time)) / Number(usdPriceAt(pool, hours[index] ?? time))));
  const mean = returns.reduce((sum, value) => sum + value, 0) / Math.max(1, returns.length);
  const spread = Math.sqrt(
    returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(1, returns.length - 1),
  );

  const depth = poolDepth(pool, now, traits);
  const center = Number(depth.price);
  const active =
    depth.grid === 'none'
      ? row.tvlUsd.status === 'exact' && !traits.drained
        ? Number(row.tvlUsd.value)
        : null
      : depth.bins
          .filter(
            (bin) => Number(bin.high) >= center * (1 - ACTIVE_REACH) && Number(bin.low) <= center * (1 + ACTIVE_REACH),
          )
          .reduce<number | null>(
            (sum, bin) => (sum !== null && bin.valueUsd.status === 'exact' ? sum + Number(bin.valueUsd.value) : null),
            0,
          );

  const random = createRandom(pool.noiseSeed + 31);
  const dayTrading = day ?? { total: 0 };
  // Distinct traders are known within a range (ADR-0103): one wallet may trade through several routers.
  const traders = Math.round(dayTrading.total * (0.18 + random.next() * 0.2));

  return {
    windows: windows.map(({ window, total, buys, value, net }) => ({
      window,
      priceChangePercent:
        pool.createdAt > now - SPAN[window]
          ? { status: 'unavailable' as const, reason: `The pool is younger than ${window}.` }
          : (() => {
              const before = Number(usdPriceAt(pool, lastTrade(pool, now - SPAN[window])));
              return ok(signed(before > 0 ? ((priceNow - before) / before) * 100 : 0, 2));
            })(),
      swaps: ok({ total, buys }),
      volumeUsd:
        factor === null
          ? { status: 'unavailable' as const, reason: 'The volume of the pool is not measured.' }
          : ok(fixed(value * factor, 2)),
      netFlowUsd:
        factor === null
          ? { status: 'unavailable' as const, reason: 'The volume of the pool is not measured.' }
          : ok(signed(net * factor, 2)),
    })),
    volatilityPercent:
      returns.length < 6
        ? { status: 'unavailable', reason: 'The pool has less than six hours of prices.' }
        : ok(fixed(spread * Math.sqrt(24) * 100, 2)),
    activeTvlUsd:
      active === null
        ? { status: 'unavailable', reason: 'The liquidity of the pool is not measured.' }
        : ok(fixed(active, 2)),
    traders24h: pool.identity.chain.startsWith('solana:')
      ? { status: 'unavailable', reason: 'The swaps of this chain are read without their traders.' }
      : ok({ low: Math.round(traders * 0.85), high: traders }),
    asOf: now,
  };
};
