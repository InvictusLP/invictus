// `GET /v1/me/portfolio/summary`, `/performance`, `/history`, `/calendar`, `GET /v1/me/positions/:id/replay` and
// `GET /v1/me/wallets`: the portfolio pages of one account. Every answer is read from the same ledger, so the views agree with each other.
import {
  PORTFOLIO_GROUPS,
  PORTFOLIO_PERIODS,
  type PortfolioCalendar,
  type PortfolioHistoryPage,
  type PortfolioPerformance,
  type PortfolioSummary,
  type PositionReplay,
  portfolioCalendarSchema,
  portfolioHistoryPageSchema,
  portfolioPerformanceSchema,
  portfolioSummarySchema,
  positionReplaySchema,
  type ResultRow,
  type WalletList,
  walletListSchema,
} from '@/internal/schemas/private';
import { decimal, type PoolDefinition } from '../data/pools.ts';
import {
  DECIMALS,
  dayNumber,
  dayText,
  holdingCents,
  issuanceOf,
  type LedgerPosition,
  WALLETS,
} from '../data/portfolio.ts';

/** The part of a holding held for an operation in flight, in millionths. */
const reservedOf = (holding: { micro: bigint }) =>
  'reservedMicro' in holding ? (holding.reservedMicro as bigint) : 0n;

/**
 * Whether a token the wallet holds on chain is shown: every token of the token list, and a token found on chain only
 * when it has a price and is not a honeypot.
 */
const shown = (holding: { micro: bigint; cents: bigint }) =>
  !('listing' in holding) || (holding.cents > 0n && !('honeypot' in holding && holding.honeypot));

import { createRandom } from '../data/random.ts';
import { error, type MockResponse, type Scenario } from './pools.ts';

const DAY = 86_400;
const PERIOD_DAYS = { '7d': 7, '14d': 14, '30d': 30 } as const;

const usd = (cents: bigint) => decimal(cents, 2);
export const ok = <T>(value: T, now: number) => ({ status: 'exact' as const, value, observedAt: now });
const missing = (reason: string) => ({ status: 'unavailable' as const, reason });
/** `part` of `whole` in percent with two decimals, or null when there is no whole to be a part of. */
const share = (part: bigint, whole: bigint) => (whole === 0n ? null : decimal((part * 10_000n) / whole, 2));
/** A cent figure as a measured USD value, read at `at`. */
const usdAt = (cents: bigint, at: number) => ok(usd(cents), at);
/** Exact results are written by `usd` with two decimals; unknown results sort last. */
const compareNetUsd = (a: ResultRow, b: ResultRow, absolute = false) => {
  const cents = (row: ResultRow) => (row.netUsd.status === 'exact' ? BigInt(row.netUsd.value.replace('.', '')) : null);
  const left = cents(a);
  const right = cents(b);
  if (left === null) return right === null ? 0 : 1;
  if (right === null) return -1;
  const first = absolute && left < 0n ? -left : left;
  const second = absolute && right < 0n ? -right : right;
  return first === second ? 0 : first > second ? -1 : 1;
};
/** A part of a whole as a measured percent; unavailable when there is no whole to take it of. */
const shareAt = (part: bigint, whole: bigint, at: number) => {
  const percent = share(part, whole);
  return percent === null ? missing('There is nothing to take it as a part of.') : ok(percent, at);
};
const measuredShare = (part: bigint, whole: bigint, now: number, reason: string) => {
  const value = share(part, whole);
  return value === null ? missing(reason) : ok(value, now);
};
const total = (values: readonly bigint[]) => values.reduce((sum, value) => sum + value, 0n);

export const poolRef = (pool: PoolDefinition, now: number) => ({
  identity: pool.identity,
  base: pool.base,
  quote: pool.quote,
  feePercent: ok(decimal(BigInt(pool.feeHundredthsOfBps), 4), now),
  spacing: pool.spacing,
});
const poolKey = ({ identity }: PoolDefinition) =>
  [identity.chain, identity.protocol, identity.variant, identity.deployment, identity.poolKey.value].join('/');
const tokenKey = (pool: PoolDefinition, side: 'base' | 'quote') =>
  `${pool.identity.chain}/${pool[side].address ?? 'native'}`;

/** What a position earned and lost over its whole life so far. */
const resultOf = (position: LedgerPosition) => {
  let fees = 0n;
  let price = 0n;
  for (const day of position.days) {
    fees += day.fees;
    price += day.hold + day.divergence;
  }
  const gas = position.gasOpen + position.gasClose;
  return { fees, price, gas, realized: fees + price, net: fees + price - gas };
};

/** What the positions closed on one day made together: a result is realized on the day a position is closed. */
const closedOn = (ledger: readonly LedgerPosition[], day: number) => {
  const positions = ledger.filter((position) => position.closed === day);
  const results = positions.map(resultOf);
  return {
    day,
    closed: positions.length,
    realized: total(results.map((result) => result.net)),
    // The day in two: the gains of the positions that ended up, and the losses of those that ended down.
    profit: total(results.map((result) => (result.net > 0n ? result.net : 0n))),
    loss: total(results.map((result) => (result.net < 0n ? result.net : 0n))),
    fees: total(results.map((result) => result.fees)),
    volume: total(positions.map((position) => position.capital)),
  };
};

/** What the open positions gained or lost on one day, before it is realized. */
const openOn = (ledger: readonly LedgerPosition[], day: number) => {
  let price = 0n;
  let fees = 0n;
  for (const position of ledger) {
    const entry = position.closed === null ? position.days[day - position.opened] : undefined;
    if (!entry) continue;
    price += entry.hold + entry.divergence;
    fees += entry.fees;
  }
  return { price, fees };
};

export const stateOf = (pricePosition: number) =>
  pricePosition < 0 || pricePosition > 100
    ? ('out-of-range' as const)
    : pricePosition <= 10 || pricePosition >= 90
      ? ('near-edge' as const)
      : ('in-range' as const);
/** Out of range first, then near an end, then the rest: the positions that need attention lead. */
const URGENCY = { 'out-of-range': 0, 'near-edge': 1, 'in-range': 2 } as const;

/** The same for every endpoint: the scenario that fails, the ledger the scenario leaves, and the delay. */
export const prepare = (ledger: readonly LedgerPosition[], scenario: Scenario, what: string) => {
  if (scenario === 'error-500') return { failed: error(500, 'internal', `${what} could not be read.`) };
  if (scenario === 'error-429') return { failed: error(429, 'rate_limited', 'Too many requests.', 30) };
  // What each wallet holds on chain, less the tokens the account is never shown (`shown`).
  const wallets = (scenario === 'empty' ? [] : WALLETS).map((wallet) => ({
    ...wallet,
    holdings: wallet.holdings.filter(shown),
  }));
  return { ledger: scenario === 'empty' ? [] : ledger, wallets, delayMs: scenario === 'slow' ? 1500 : 0 };
};

/** The first day the account has a position on, or null with no history. */
const firstDayOf = (ledger: readonly LedgerPosition[]) =>
  ledger.length === 0 ? null : Math.min(...ledger.map((position) => position.opened));

/** The days of a period that the account has history for, oldest first. */
const daysOf = (ledger: readonly LedgerPosition[], today: number, length: number) => {
  const first = firstDayOf(ledger);
  if (first === null) return [];
  const start = Math.max(first, today - length + 1);
  return Array.from({ length: today - start + 1 }, (_, index) => start + index);
};

/** The day with the highest, or the lowest, realized result among the days that closed a position. */
const extreme = (days: readonly ReturnType<typeof closedOn>[], pick: (a: bigint, b: bigint) => boolean) => {
  const found = days
    .filter((day) => day.closed > 0)
    .reduce<ReturnType<typeof closedOn> | null>(
      (best, day) => (best === null || pick(day.realized, best.realized) ? day : best),
      null,
    );
  return found ? { day: dayText(found.day), valueUsd: usd(found.realized) } : null;
};

/** The chains of the app by their short id, as the top bar's selector sends them (`?chain=base,solana`). */
const CHAIN_IDS: Record<string, string> = {
  solana: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
  ethereum: 'eip155:1',
  base: 'eip155:8453',
  robinhood: 'eip155:4663',
  bsc: 'eip155:56',
  arc: 'eip155:5042',
  hyperevm: 'eip155:999',
};

/**
 * The positions on the chains asked for, or every position when none is asked for; null for a chain the mock does
 * not know, which is a bad request rather than an empty answer.
 */
export const onChains = (positions: readonly LedgerPosition[], params: URLSearchParams) => {
  const asked = params.get('chain')?.split(',').filter(Boolean) ?? [];
  if (asked.length === 0) return positions;
  const caips = asked.map((id) => CHAIN_IDS[id]);
  if (caips.some((caip) => caip === undefined)) return null;
  return positions.filter((position) => caips.includes(position.pool.identity.chain));
};

export const portfolioSummary = (
  allPositions: readonly LedgerPosition[],
  scenario: Scenario,
  params: URLSearchParams,
  now: number,
): MockResponse => {
  const scoped = onChains(allPositions, params);
  if (scoped === null) return error(400, 'bad_request', 'A chain of the query is not known.');
  const ready = prepare(scoped, scenario, 'The portfolio');
  if ('failed' in ready) return ready.failed;
  const period = PORTFOLIO_PERIODS.find((value) => value === (params.get('period') ?? '30d'));
  if (!period) return error(400, 'bad_request', 'The period is not valid.');
  const { ledger, wallets } = ready;
  const degraded = scenario === 'degraded';
  const today = dayNumber(now);

  const open = ledger
    .filter((position) => position.closed === null)
    .map((position) => ({
      position,
      value: position.capital + resultOf(position).price,
      state: stateOf(position.pricePosition),
    }))
    .sort((a, b) => URGENCY[a.state] - URGENCY[b.state] || (a.value === b.value ? 0 : a.value > b.value ? -1 : 1));
  const liquidity = total(open.map((item) => item.value));
  const unclaimed = total(open.map((item) => item.position.unclaimed));
  const wallet = total(wallets.flatMap((item) => item.holdings.map(holdingCents)));
  const value = wallet + liquidity + unclaimed;
  const moved = openOn(ledger, today);
  const closed = ledger.filter((position) => position.closed !== null);

  const days = daysOf(ledger, today, PERIOD_DAYS[period]).map((day) => closedOn(ledger, day));
  const bucket = (state: ReturnType<typeof stateOf>) => {
    const items = open.filter((item) => item.state === state);
    const worth = total(items.map((item) => item.value));
    return { positions: items.length, valueUsd: usdAt(worth, now), percent: share(worth, liquidity) };
  };
  const largest = open.reduce<(typeof open)[number] | null>(
    (best, item) => (best === null || item.position.unclaimed > best.position.unclaimed ? item : best),
    null,
  );
  const noBase = 'The account held nothing a day ago.';
  /** The parts of the liquidity by one key, largest first: seven at most, and the rest as one part. */
  const slices = (parts: { key: string; label: string; value: bigint }[]) => {
    const merged = new Map<string, { key: string; label: string; value: bigint }>();
    for (const part of parts) {
      const known = merged.get(part.key);
      if (known) known.value += part.value;
      else merged.set(part.key, { ...part });
    }
    const sorted = [...merged.values()].sort((a, b) => (a.value === b.value ? 0 : a.value > b.value ? -1 : 1));
    const kept = sorted.slice(0, 7);
    const rest = total(sorted.slice(7).map((item) => item.value));
    if (rest > 0n) kept.push({ key: 'other', label: 'Other', value: rest });
    return kept.map((item) => ({
      key: item.key,
      label: item.label,
      valueUsd: usdAt(item.value, now),
      percent: share(item.value, liquidity),
    }));
  };

  const body: PortfolioSummary = {
    period,
    portfolioValueUsd: ok(usd(value), now),
    portfolioChangePercent: measuredShare(moved.price + moved.fees, value - moved.price - moved.fees, now, noBase),
    portfolioTodayUsd: ok(usd(moved.price + moved.fees), now),
    activeLiquidityUsd: ok(usd(liquidity), now),
    activeLiquidityChangePercent: degraded
      ? missing('The prices of a day ago were not read.')
      : measuredShare(moved.price, liquidity - moved.price, now, noBase),
    activeRanges: open.length,
    totalPnlUsd: ok(usd(total(ledger.map((position) => resultOf(position).net))), now),
    totalReturnPercent: measuredShare(
      total(ledger.map((position) => resultOf(position).net)),
      total(ledger.map((position) => position.capital)),
      now,
      'The account has made no deposit.',
    ),
    realizedAllTimeUsd: ok(usd(total(closed.map((position) => resultOf(position).net))), now),
    walletBalanceUsd: degraded ? { status: 'stale', value: usd(wallet), observedAt: now - 900 } : ok(usd(wallet), now),
    wallets: wallets.length,
    realized: days.map((day, index) => ({
      day: dayText(day.day),
      valueUsd:
        degraded && (index === 3 || index === 4)
          ? missing('This day was not valued.')
          : ok(usd(day.realized), day.day * DAY),
    })),
    realizedUsd: ok(usd(total(days.map((day) => day.realized))), now),
    profitDays: days.filter((day) => day.realized > 0n).length,
    lossDays: days.filter((day) => day.realized < 0n).length,
    bestDay: extreme(days, (a, b) => a > b),
    heat: daysOf(ledger, today, 182).map((day) => ({
      day: dayText(day),
      valueUsd: ok(usd(closedOn(ledger, day).realized), day * DAY),
    })),
    unclaimedFeesUsd: ok(usd(unclaimed), now),
    unclaimed: {
      positions: open.filter((item) => item.position.unclaimed > 0n).length,
      largest:
        largest && largest.position.unclaimed > 0n
          ? { pool: poolRef(largest.position.pool, now), valueUsd: usdAt(largest.position.unclaimed, now) }
          : null,
    },
    health: { inRange: bucket('in-range'), nearEdge: bucket('near-edge'), outOfRange: bucket('out-of-range') },
    allocation: {
      chain: slices(
        open.map((item) => ({
          key: item.position.pool.identity.chain,
          label: item.position.pool.identity.chain,
          value: item.value,
        })),
      ),
      protocol: slices(
        open.map((item) => ({
          key: item.position.pool.identity.protocol,
          label: item.position.pool.identity.protocol,
          value: item.value,
        })),
      ),
      // A position holds two tokens; its value is counted half to each, so the parts add up to the liquidity.
      token: slices(
        open.flatMap((item) => [
          {
            key: tokenKey(item.position.pool, 'base'),
            label: item.position.pool.base.symbol,
            value: item.value - item.value / 2n,
          },
          {
            key: tokenKey(item.position.pool, 'quote'),
            label: item.position.pool.quote.symbol,
            value: item.value / 2n,
          },
        ]),
      ),
    },
    pools: grouped(
      closed.filter((position) => (position.closed ?? 0) > today - PERIOD_DAYS[period]),
      'pool',
      now,
    )
      .sort((a, b) => compareNetUsd(a, b, true))
      .slice(0, 8)
      .flatMap((row) =>
        row.subject.kind === 'pool'
          ? [{ pool: row.subject.pool, netUsd: row.netUsd, feesUsd: row.feesUsd, closed: row.closed }]
          : [],
      ),
    asOf: now,
  };
  return { status: 200, body: portfolioSummarySchema.parse(body), delayMs: ready.delayMs };
};

type Contribution = { capital: bigint; exit: bigint; fees: bigint; realized: bigint; gas: bigint; net: bigint };
const NOTHING: Contribution = { capital: 0n, exit: 0n, fees: 0n, realized: 0n, gas: 0n, net: 0n };
const FIELDS = ['capital', 'exit', 'fees', 'realized', 'gas', 'net'] as const;
const add = (a: Contribution, b: Contribution) =>
  Object.fromEntries(FIELDS.map((field) => [field, a[field] + b[field]])) as Contribution;
/** One half of a contribution; the two halves add up to the whole, to the cent. */
const half = (whole: Contribution, first: boolean) =>
  Object.fromEntries(
    FIELDS.map((field) => [field, first ? whole[field] - whole[field] / 2n : whole[field] / 2n]),
  ) as Contribution;
const contributionOf = (position: LedgerPosition): Contribution => {
  const result = resultOf(position);
  return {
    capital: position.capital,
    exit: position.capital + result.price,
    fees: result.fees,
    realized: result.realized,
    gas: result.gas,
    net: result.net,
  };
};

const rowOf = (
  key: string,
  subject: ResultRow['subject'],
  sum: Contribution,
  counts: { closed: number; wins: number; partial: boolean },
  at: number,
): ResultRow => ({
  key,
  subject,
  capitalUsd: usdAt(sum.capital, at),
  exitUsd: usdAt(sum.exit, at),
  feesUsd: usdAt(sum.fees, at),
  realizedUsd: usdAt(sum.realized, at),
  gasUsd: usdAt(sum.gas, at),
  netUsd: usdAt(sum.net, at),
  feesPercent: shareAt(sum.fees, sum.capital, at),
  netPercent: shareAt(sum.net, sum.capital, at),
  ...counts,
});

/**
 * How many points of price come before the one a position was opened at: the market a replay shows first (owner,
 * 2026-10-15). The position shares the rest of the 96 points of a replay out over its days.
 */
const LEAD = 24;
const MOST_POINTS = 96;

/**
 * The price around a position, in millionths of the price it was opened at. Each day of the position is a few points
 * that together move the price by what holding gained or lost that day; before it, the market wanders for a while and
 * arrives at the opening price. The range is a band around the opening price. The same position gives the same
 * prices.
 */
const pricesOf = (position: LedgerPosition) => {
  const random = createRandom(Number(position.capital % 1_000_003n) + position.opened * 31);
  // The lead is walked backward from the opening price, so it ends exactly on it.
  const lead: bigint[] = [1_000_000n];
  for (let index = 1; index < LEAD; index += 1) {
    const after = lead[0] ?? 1_000_000n;
    lead.unshift(after - (after * BigInt(random.int(-6000, 6000))) / 1_000_000n);
  }
  // A short position gets more points a day, so it is never shorter on the replay than the market before it.
  const perDay = Math.max(1, Math.min(LEAD, Math.floor((MOST_POINTS - LEAD) / Math.max(position.days.length, 1))));
  const held: bigint[] = [];
  let price = 1_000_000n;
  for (const day of position.days) {
    const end = price + (price * day.hold) / position.capital;
    // The points of a day wander on their way to where the day ends, and the last of them arrives there.
    for (let part = 1; part <= perDay; part += 1) {
      const straight = price + ((end - price) * BigInt(part)) / BigInt(perDay);
      held.push(part === perDay ? end : straight + (straight * BigInt(random.int(-2500, 2500))) / 1_000_000n);
    }
    price = end;
  }
  const prices = [...lead, ...held].slice(0, MOST_POINTS);
  // The range is a band around the opening price, between about 2.4 and 5.2 percent either way.
  const width = 24_000n + (position.capital % 5n) * 7_000n;
  // The candles (DRAFT): each opens where the one before closed and closes on its point, with a wick either side; a
  // point is an even share of the position's time, so the market before it runs at the same pace.
  const step = Math.max(1, Math.floor((position.days.length * DAY) / Math.max(held.length, 1)));
  const openedAt = position.opened * DAY;
  const candles = prices.map((close, index) => {
    const open = prices[index - 1] ?? close;
    const top = open > close ? open : close;
    const bottom = open > close ? close : open;
    const wick = (top * BigInt(random.int(300, 2600))) / 1_000_000n;
    return {
      at: openedAt + (index - (LEAD - 1)) * step,
      open: decimal(open, 6),
      high: decimal(top + wick, 6),
      low: decimal(bottom - (bottom * BigInt(random.int(300, 2600))) / 1_000_000n, 6),
      close: decimal(close, 6),
    };
  });
  // The net result at each candle (DRAFT): the gas of opening, then each day's fees and price move shared over its
  // points, and the gas of closing at the last, so the replay ends on the net result of the card.
  const pnl: (string | null)[] = prices.map(() => null);
  let before = -position.gasOpen;
  pnl[LEAD - 1] = decimal(before, 2);
  position.days.forEach((day, dayIndex) => {
    const total = day.fees + day.hold + day.divergence;
    for (let part = 1; part <= perDay; part += 1) {
      const at = LEAD - 1 + dayIndex * perDay + part;
      if (at < prices.length) pnl[at] = decimal(before + (total * BigInt(part)) / BigInt(perDay), 2);
    }
    before += total;
  });
  const lastPoint = prices.length - 1;
  if (lastPoint >= LEAD) pnl[lastPoint] = decimal(before - position.gasClose, 2);
  // What the user did while it was open (DRAFT): a quarter more liquidity a third of the way in, on a position of
  // three days or more, and the fees claimed at the end of every other day.
  const events: PositionReplay['events'] = [];
  const third = LEAD - 1 + Math.floor(position.days.length / 3) * perDay + 1;
  if (position.days.length >= 3 && third < lastPoint)
    events.push({ candle: third, kind: 'add', usd: usd(position.capital / 4n) });
  let unclaimed = 0n;
  position.days.forEach((day, dayIndex) => {
    unclaimed += day.fees;
    const at = LEAD - 1 + (dayIndex + 1) * perDay;
    if (dayIndex % 2 === 1 && unclaimed > 0n && at < lastPoint && events.length < 32) {
      events.push({ candle: at, kind: 'claim', usd: usd(unclaimed) });
      unclaimed = 0n;
    }
  });
  return {
    candles,
    // Measured at each candle's close; null only before the position was opened.
    pnlUsd: pnl.map((value, index) => {
      const at = candles[index]?.at;
      return value === null || at === undefined ? null : ok(value, at);
    }),
    events,
    prices: prices.map((item) => decimal(item, 6)),
    lead: LEAD - 1,
    rangeLow: decimal(1_000_000n - width, 6),
    rangeHigh: decimal(1_000_000n + width, 6),
  };
};

const positionRow = (position: LedgerPosition, now: number): ResultRow => {
  const sum = contributionOf(position);
  return rowOf(
    position.id,
    {
      kind: 'position',
      id: position.id,
      pool: poolRef(position.pool, now),
      openedAt: position.opened * DAY,
      // A position is closed at some hour of its day; the mock takes noon.
      closedAt: Math.min(now, (position.closed ?? position.opened) * DAY + DAY / 2),
      heldSeconds: position.days.length * DAY,
    },
    sum,
    { closed: 1, wins: sum.net > 0n ? 1 : 0, partial: position.partial },
    now,
  );
};

/** The closed positions grouped one way. Whatever the grouping, the money of the rows adds up to the same total. */
const grouped = (
  closed: readonly LedgerPosition[],
  group: (typeof PORTFOLIO_GROUPS)[number],
  now: number,
): ResultRow[] => {
  if (group === 'position') return closed.map((position) => positionRow(position, now));
  type Entry = { subject: ResultRow['subject']; sum: Contribution; closed: number; wins: number; partial: boolean };
  const entries = new Map<string, Entry>();
  const put = (key: string, subject: ResultRow['subject'], part: Contribution, position: LedgerPosition) => {
    const entry = entries.get(key) ?? { subject, sum: NOTHING, closed: 0, wins: 0, partial: false };
    entry.sum = add(entry.sum, part);
    entry.closed += 1;
    entry.wins += resultOf(position).net > 0n ? 1 : 0;
    entry.partial ||= position.partial;
    entries.set(key, entry);
  };
  for (const position of closed) {
    const whole = contributionOf(position);
    const { pool } = position;
    if (group === 'token') {
      // A position holds two tokens; its result is counted half to each, so the rows add up to the total.
      put(tokenKey(pool, 'base'), { kind: 'token', token: pool.base }, half(whole, true), position);
      put(tokenKey(pool, 'quote'), { kind: 'token', token: pool.quote }, half(whole, false), position);
    } else if (group === 'pool') {
      put(poolKey(pool), { kind: 'pool', pool: poolRef(pool, now) }, whole, position);
    } else {
      const key = `${pool.base.symbol}/${pool.quote.symbol}`;
      const known = entries.get(key)?.subject;
      const chains = known?.kind === 'pair' ? known.chains : [];
      if (!chains.includes(pool.identity.chain)) chains.push(pool.identity.chain);
      put(key, { kind: 'pair', base: pool.base, quote: pool.quote, chains }, whole, position);
    }
  }
  return [...entries.entries()].map(([key, entry]) =>
    rowOf(key, entry.subject, entry.sum, { closed: entry.closed, wins: entry.wins, partial: entry.partial }, now),
  );
};

/** Position rows are newest first, as a history is read; grouped rows are largest result first. */
const ordered = (rows: ResultRow[], group: (typeof PORTFOLIO_GROUPS)[number]) =>
  group === 'position'
    ? rows.sort(
        (a, b) =>
          (b.subject.kind === 'position' ? b.subject.closedAt : 0) -
          (a.subject.kind === 'position' ? a.subject.closedAt : 0),
      )
    : rows.sort(compareNetUsd);

/** How many rows of the history a page holds. */
const HISTORY_PAGE = 25;

/**
 * A page of the history, after the rows a cursor counts. The mock's cursor is that count as decimal text; the web
 * only sends it back. `null` is a cursor that is not valid.
 */
const historyPage = (rows: readonly ResultRow[], cursor: string | null) => {
  if (cursor !== null && !/^\d{1,6}$/.test(cursor)) return null;
  const after = cursor === null ? 0 : Number(cursor);
  const end = after + HISTORY_PAGE;
  return { rows: rows.slice(after, end), nextCursor: end < rows.length ? String(end) : null };
};

export const portfolioPerformance = (
  allPositions: readonly LedgerPosition[],
  scenario: Scenario,
  params: URLSearchParams,
  now: number,
): MockResponse => {
  const scoped = onChains(allPositions, params);
  if (scoped === null) return error(400, 'bad_request', 'A chain of the query is not known.');
  const ready = prepare(scoped, scenario, 'The performance');
  if ('failed' in ready) return ready.failed;
  const period = PORTFOLIO_PERIODS.find((value) => value === (params.get('period') ?? '30d'));
  const group = PORTFOLIO_GROUPS.find((value) => value === (params.get('group') ?? 'position'));
  if (!period || !group) return error(400, 'bad_request', 'The query is not valid.');
  const { ledger } = ready;
  const degraded = scenario === 'degraded';
  const today = dayNumber(now);
  const start = today - PERIOD_DAYS[period] + 1;

  const days = daysOf(ledger, today, PERIOD_DAYS[period]).map((day) => closedOn(ledger, day));
  let running = 0n;
  const cumulative = days.map((day) => {
    running += day.realized;
    return running;
  });
  const closed = ledger.filter((position) => position.closed !== null && position.closed >= start);
  const sum = closed.map(contributionOf).reduce(add, NOTHING);
  const wins = closed.filter((position) => resultOf(position).net > 0n).length;
  const noneClosed = 'No position was closed in this period.';

  const body: PortfolioPerformance = {
    period,
    group,
    netPnlUsd: ok(usd(sum.net), now),
    roiPercent: degraded
      ? missing('The deposits of this period were not read.')
      : measuredShare(sum.net, sum.capital, now, noneClosed),
    feesEarnedUsd: ok(usd(sum.fees), now),
    totalVolumeUsd: ok(usd(total(ledger.map((position) => position.capital))), now),
    winRate:
      closed.length === 0
        ? missing(noneClosed)
        : ok({ percent: share(BigInt(wins), BigInt(closed.length)) ?? '0.00', wins, closed: closed.length }, now),
    closedPositions: closed.length,
    openedPositions: ledger.filter((position) => position.opened >= start).length,
    expectedValueUsd: closed.length === 0 ? missing(noneClosed) : ok(usd(sum.net / BigInt(closed.length)), now),
    days: days.map((day, index) => ({
      day: dayText(day.day),
      result:
        degraded && (index === 2 || index === 3)
          ? missing('This day was not valued.')
          : ok(
              {
                realizedUsd: usd(day.realized),
                profitUsd: usd(day.profit),
                lossUsd: usd(day.loss),
                cumulativeUsd: usd(cumulative[index] ?? 0n),
                closed: day.closed,
              },
              day.day * DAY,
            ),
    })),
    bestDay: extreme(days, (a, b) => a > b),
    worstDay: extreme(days, (a, b) => a < b),
    closes: [...closed]
      .sort((a, b) => (b.closed ?? 0) - (a.closed ?? 0))
      .slice(0, 200)
      .map((position) => {
        const part = contributionOf(position);
        return {
          heldSeconds: position.days.length * DAY,
          capitalUsd: usdAt(part.capital, now),
          netUsd: usdAt(part.net, now),
          netPercent: shareAt(part.net, part.capital, now),
        };
      }),
    counts: {
      token: grouped(closed, 'token', now).length,
      pair: grouped(closed, 'pair', now).length,
      pool: grouped(closed, 'pool', now).length,
      position: closed.length,
    },
    ...(historyPage(ordered(grouped(closed, group, now), group), null) ?? { rows: [], nextCursor: null }),
    total: {
      capitalUsd: usdAt(sum.capital, now),
      feesUsd: usdAt(sum.fees, now),
      realizedUsd: usdAt(sum.realized, now),
      netUsd: usdAt(sum.net, now),
      closed: closed.length,
      wins,
    },
    asOf: now,
  };
  return { status: 200, body: portfolioPerformanceSchema.parse(body), delayMs: ready.delayMs };
};

/** The pages of the history after the first, which the performance carries. */
export const portfolioHistory = (
  allPositions: readonly LedgerPosition[],
  scenario: Scenario,
  params: URLSearchParams,
  now: number,
): MockResponse => {
  const scoped = onChains(allPositions, params);
  if (scoped === null) return error(400, 'bad_request', 'A chain of the query is not known.');
  const ready = prepare(scoped, scenario, 'The history');
  if ('failed' in ready) return ready.failed;
  const period = PORTFOLIO_PERIODS.find((value) => value === (params.get('period') ?? '30d'));
  const group = PORTFOLIO_GROUPS.find((value) => value === (params.get('group') ?? 'position'));
  if (!period || !group) return error(400, 'bad_request', 'The query is not valid.');
  const start = dayNumber(now) - PERIOD_DAYS[period] + 1;
  const closed = ready.ledger.filter((position) => position.closed !== null && position.closed >= start);
  const page = historyPage(ordered(grouped(closed, group, now), group), params.get('cursor'));
  if (!page) return error(400, 'bad_request', 'The cursor is not valid.');
  const body: PortfolioHistoryPage = { ...page, asOf: now };
  return { status: 200, body: portfolioHistoryPageSchema.parse(body), delayMs: ready.delayMs };
};

export const positionReplay = (
  allPositions: readonly LedgerPosition[],
  scenario: Scenario,
  id: string,
  now: number,
): MockResponse => {
  const ready = prepare(allPositions, scenario, 'The replay');
  if ('failed' in ready) return ready.failed;
  // Only a closed position has a replay: an open one has not ended yet.
  const position = ready.ledger.find((item) => item.id === id && item.closed !== null);
  if (!position) return error(404, 'not_found', 'There is no closed position with this id.');
  const body: PositionReplay = { id, ...pricesOf(position), asOf: now };
  return { status: 200, body: positionReplaySchema.parse(body), delayMs: ready.delayMs };
};

const monthText = (day: number) => dayText(day).slice(0, 7);

export const portfolioCalendar = (
  allPositions: readonly LedgerPosition[],
  scenario: Scenario,
  params: URLSearchParams,
  now: number,
): MockResponse => {
  const scoped = onChains(allPositions, params);
  if (scoped === null) return error(400, 'bad_request', 'A chain of the query is not known.');
  const ready = prepare(scoped, scenario, 'The calendar');
  if ('failed' in ready) return ready.failed;
  const today = dayNumber(now);
  const month = params.get('month') ?? monthText(today);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month > monthText(today))
    return error(400, 'bad_request', 'The month is not valid.');
  const { ledger } = ready;
  const [year, monthOfYear] = month.split('-').map(Number) as [number, number];
  const first = Date.UTC(year, monthOfYear - 1, 1) / (DAY * 1000);
  const last = Math.min(today, Date.UTC(year, monthOfYear, 0) / (DAY * 1000));
  const days = Array.from({ length: last - first + 1 }, (_, index) => closedOn(ledger, first + index));
  const firstDay = firstDayOf(ledger);
  const unvalued = (index: number) => scenario === 'degraded' && index === 5;
  const valued = days.filter((_, index) => !unvalued(index));

  const body: PortfolioCalendar = {
    month,
    today: dayText(today),
    days: days.map((day, index) => ({
      day: dayText(day.day),
      result: unvalued(index)
        ? missing('This day was not valued.')
        : ok(
            { realizedUsd: usd(day.realized), feesUsd: usd(day.fees), volumeUsd: usd(day.volume), closed: day.closed },
            day.day * DAY,
          ),
    })),
    totals: {
      realizedUsd: usdAt(total(valued.map((day) => day.realized)), now),
      feesUsd: usdAt(total(valued.map((day) => day.fees)), now),
      volumeUsd: usdAt(total(valued.map((day) => day.volume)), now),
      profitDays: valued.filter((day) => day.realized > 0n).length,
      lossDays: valued.filter((day) => day.realized < 0n).length,
    },
    closed: ledger
      .filter((position) => position.closed !== null && position.closed >= first && position.closed <= last)
      .sort((a, b) => (b.closed ?? 0) - (a.closed ?? 0))
      .slice(0, 200)
      .map((position) => positionRow(position, now)),
    firstMonth: firstDay === null ? null : monthText(firstDay),
    asOf: now,
  };
  return { status: 200, body: portfolioCalendarSchema.parse(body), delayMs: ready.delayMs };
};

export const walletList = (scenario: Scenario, now: number): MockResponse => {
  const ready = prepare([], scenario, 'The wallets');
  if ('failed' in ready) return ready.failed;
  const unpriced = (symbol: string) => scenario === 'degraded' && symbol === 'HYPE';
  const worth = (wallet: (typeof ready.wallets)[number]) => total(wallet.holdings.map(holdingCents));
  const everything = total(ready.wallets.map(worth));
  const body: WalletList = {
    totalUsd: ok(usd(everything), now),
    wallets: ready.wallets.map((wallet) => ({
      id: wallet.id,
      name: wallet.name,
      kind: wallet.kind,
      family: wallet.family,
      address: wallet.address,
      valueUsd: ok(usd(worth(wallet)), now),
      percent: share(worth(wallet), everything) ?? '0.00',
      holdings: wallet.holdings.map((holding) => ({
        percent: share(holdingCents(holding), worth(wallet)) ?? '0.00',
        token: {
          chain: holding.chain,
          address: holding.address,
          symbol: holding.symbol,
          name: holding.name,
          logoUrl: null,
          decimals: DECIMALS[holding.symbol] ?? 18,
        },
        chain: holding.chain,
        decimals: DECIMALS[holding.symbol] ?? 18,
        issuance: issuanceOf(holding.symbol),
        listing: 'listing' in holding ? holding.listing : 'registry',
        amount: decimal(holding.micro, 6),
        reserved: decimal(reservedOf(holding), 6),
        available: decimal(holding.micro - reservedOf(holding), 6),
        inTransit: decimal('inTransitMicro' in holding ? holding.inTransitMicro : 0n, 6),
        priceUsd: unpriced(holding.symbol)
          ? missing('The price of this token was not read.')
          : ok(usd(holding.cents), now),
        valueUsd: unpriced(holding.symbol)
          ? missing('The price of this token was not read.')
          : ok(usd(holdingCents(holding)), now),
      })),
    })),
    asOf: now,
  };
  return { status: 200, body: walletListSchema.parse(body), delayMs: ready.delayMs };
};
