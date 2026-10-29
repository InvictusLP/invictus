// The share card of each result of the portfolio: what it says, built from the figures already on screen.

import type {
  PortfolioCalendar,
  PortfolioPerformance,
  PortfolioSummary,
  PositionReplay,
  ResultRow,
} from '@invictus/contracts';
import { protocolOf, versionLabel } from '@/components/identity/registry';
import type { CardContent } from '@/features/share';
import {
  formatAgePair,
  formatApr,
  formatChange,
  formatDay,
  formatMoment,
  formatMonth,
  formatResult,
  formatUsd,
} from '@/lib/format';
import type { Money } from '@/lib/fx';
import { logoSrc } from '@/lib/logos';
import { exactValue, isExact } from '@/lib/measured';

/**
 * The writers of a card's amounts, in the currency of `money`, and the code its result is labelled with. A card is a
 * picture that is kept and passed on, so it writes only exact figures: any other figure is a dash.
 */
const writers = (money: Money) => {
  const signed = (value: string) => formatResult(value, money) ?? '';
  const usd = (value: string) => formatUsd(value, money) ?? '';
  return {
    signed,
    usd,
    exactUsd: (measured: MeasuredUsd) => {
      const value = exactValue(measured);
      return value === null ? '—' : usd(value);
    },
    currency: money.currency.toUpperCase(),
  };
};
type MeasuredUsd = PortfolioSummary['portfolioValueUsd'];
const dayOf = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);

/** The realized result of each day added up, as numbers for the line of a card. A day not valued is a gap. */
const runningTotal = (values: readonly (string | null)[]) => {
  let sum = 0;
  return values.map((value) => {
    if (value === null) return null;
    sum += Number(value);
    return sum;
  });
};

/** The card of the whole portfolio: its total result, and what it holds. */
export const summaryCard = (data: PortfolioSummary, money: Money): CardContent | null => {
  const { signed, usd, currency } = writers(money);
  if (!isExact(data.totalPnlUsd)) return null;
  const value = signed(data.totalPnlUsd.value);
  const days = data.realized.map((day) => exactValue(day.valueUsd));
  const figure = (label: string, measured: PortfolioSummary['portfolioValueUsd']) =>
    isExact(measured) ? [{ label, value: usd(measured.value) }] : [];
  return {
    currency,
    name: 'Portfolio',
    eyebrow: 'Portfolio',
    title: 'Total PnL',
    subtitle: `${data.activeRanges} active ranges · ${data.wallets} wallets`,
    value,
    loss: value.startsWith('-'),
    stats: [
      ...figure('Value', data.portfolioValueUsd),
      ...figure('Liquidity', data.activeLiquidityUsd),
      ...(isExact(data.realizedUsd)
        ? [{ label: `Realized ${data.period.toUpperCase()}`, value: signed(data.realizedUsd.value) }]
        : []),
      ...figure('Unclaimed', data.unclaimedFeesUsd),
    ],
    stamp: formatMoment(data.asOf),
    chart: { kind: 'line', values: runningTotal(days) },
  };
};

/** The card of a period: its realized result, how it was made, and the line it ran along. */
export const performanceCard = (data: PortfolioPerformance, money: Money): CardContent | null => {
  const { signed, usd, currency } = writers(money);
  if (!isExact(data.netPnlUsd)) return null;
  const value = signed(data.netPnlUsd.value);
  const days = data.days.map((day) => exactValue(day.result));
  return {
    currency,
    name: `Realized PnL (${data.period.toUpperCase()})`,
    eyebrow: `Last ${data.period.replace('d', '')} days`,
    title: 'Realized PnL',
    subtitle: `${data.openedPositions} opened · ${data.closedPositions} closed`,
    value,
    loss: value.startsWith('-'),
    stats: [
      ...(isExact(data.totalVolumeUsd) ? [{ label: 'Volume', value: usd(data.totalVolumeUsd.value) }] : []),
      ...(isExact(data.winRate) ? [{ label: 'Win rate', value: formatApr(data.winRate.value.percent) ?? '' }] : []),
      { label: 'Positions', value: String(data.closedPositions) },
      ...(data.bestDay ? [{ label: 'Best day', value: signed(data.bestDay.valueUsd) }] : []),
    ],
    stamp: formatMoment(data.asOf),
    chart: {
      kind: 'line',
      values: days.map((day) => (day ? Number(day.cumulativeUsd) : null)),
    },
  };
};

/** The card of a month: its realized result, and the month itself as a grid of days. */
export const calendarCard = (data: PortfolioCalendar, money: Money): CardContent | null => {
  const { signed, exactUsd, currency } = writers(money);
  const { totals } = data;
  const realized = exactValue(totals.realizedUsd);
  if (realized === null) return null;
  const value = signed(realized);
  const month = formatMonth(data.month) ?? data.month;
  const [year, at] = data.month.split('-').map(Number) as [number, number];
  const byDay = new Map(data.days.map((entry) => [entry.day, entry]));
  // The day that made the most. The figures are compared as numbers only to choose it; the card writes its text.
  const best = data.days.reduce<string | null>((top, entry) => {
    const result = isExact(entry.result) && entry.result.value.closed > 0 ? entry.result.value.realizedUsd : null;
    return result !== null && Number(result) > 0 && (top === null || Number(result) > Number(top)) ? result : top;
  }, null);
  return {
    currency,
    name: `Realized PnL (${month})`,
    eyebrow: month,
    title: 'Realized PnL',
    subtitle: `${totals.profitDays} profit days · ${totals.lossDays} loss days`,
    value,
    loss: value.startsWith('-'),
    // Five figures under the month (owner, 2026-10-15): what it moved and earned, how many days ended either way, and
    // its best day, when a day ended in profit.
    stats: [
      { label: 'Volume', value: exactUsd(totals.volumeUsd) },
      { label: 'Fees', value: exactUsd(totals.feesUsd) },
      { label: 'Profit days', value: String(totals.profitDays) },
      { label: 'Loss days', value: String(totals.lossDays) },
      ...(best ? [{ label: 'Best day', value: signed(best) }] : []),
    ],
    stamp: formatMoment(data.asOf),
    calendar: {
      lead: (new Date(Date.UTC(year, at - 1, 1)).getUTCDay() + 6) % 7,
      days: Array.from({ length: new Date(Date.UTC(year, at, 0)).getUTCDate() }, (_, index) => {
        const entry = byDay.get(`${data.month}-${String(index + 1).padStart(2, '0')}`);
        const result = isExact(entry?.result) && entry.result.value.closed > 0 ? entry.result.value : null;
        const text = result ? signed(result.realizedUsd) : '';
        return { day: index + 1, text, tone: !result ? 'none' : text.startsWith('-') ? 'loss' : 'gain' };
      }),
    },
  };
};

/** The positions closed on a UTC day, newest first, as the calendar lists them. */
export const closedOn = (data: PortfolioCalendar, day: string) =>
  data.closed.filter((row) => row.subject.kind === 'position' && dayOf(row.subject.closedAt) === day);

/** The card of one day of the calendar: its realized result, and the line its positions ran along as they closed. */
export const dayCard = (data: PortfolioCalendar, day: string, money: Money): CardContent | null => {
  const { signed, usd, currency } = writers(money);
  const entry = data.days.find((item) => item.day === day);
  if (!isExact(entry?.result) || entry.result.value.closed === 0) return null;
  const result = entry.result.value;
  const value = signed(result.realizedUsd);
  const label = formatDay(day) ?? day;
  // Oldest first, so the line runs the way the day did.
  const rows = closedOn(data, day).reverse();
  const best = rows.reduce<string | null>((top, row) => {
    const net = exactValue(row.netUsd);
    return net !== null && Number(net) > 0 && (top === null || Number(net) > Number(top)) ? net : top;
  }, null);
  return {
    currency,
    name: `Realized PnL (${label})`,
    eyebrow: `${label}, ${day.slice(0, 4)}`,
    title: 'Realized PnL',
    subtitle: `${result.closed} ${result.closed === 1 ? 'position' : 'positions'} closed`,
    value,
    loss: value.startsWith('-'),
    stats: [
      { label: 'Volume', value: usd(result.volumeUsd) },
      { label: 'Fees', value: usd(result.feesUsd) },
      { label: 'Positions', value: String(result.closed) },
      ...(best ? [{ label: 'Best position', value: signed(best) }] : []),
    ],
    stamp: formatMoment(data.asOf),
    ...(rows.length > 1
      ? { chart: { kind: 'line' as const, values: runningTotal(rows.map((row) => exactValue(row.netUsd))) } }
      : {}),
  };
};

/** How many candles of the market before a position its replay shows: a few, gone by quickly (owner, 2026-10-24). */
const MARKET_CANDLES = 6;

/**
 * The replay of a position as candles, when the API gave them (owner, 2026-10-24), else as its price. Only the last
 * few candles before the position opened are kept. The result of each candle is written here, so the card only reads
 * it; before the opening the time is zero and the result is the zero of the currency.
 */
const replayChart = (replay: PositionReplay, signed: (value: string) => string): NonNullable<CardContent['chart']> => {
  if (replay.candles.length < 2)
    return {
      kind: 'price',
      prices: replay.prices.map(Number),
      lead: replay.lead,
      low: Number(replay.rangeLow),
      high: Number(replay.rangeHigh),
    };
  const from = Math.max(0, replay.lead - MARKET_CANDLES);
  const candles = replay.candles.slice(from);
  const lead = replay.lead - from;
  const openedAt = candles[lead]?.at ?? 0;
  return {
    kind: 'candles',
    candles: candles.map((candle) => ({
      open: Number(candle.open),
      high: Number(candle.high),
      low: Number(candle.low),
      close: Number(candle.close),
    })),
    lead,
    low: Number(replay.rangeLow),
    high: Number(replay.rangeHigh),
    seconds: candles.map((candle, index) => (index < lead ? 0 : candle.at - openedAt)),
    // Before the opening the result is the zero of the currency; after it, a result that is not exact is left blank.
    results: replay.pnlUsd.slice(from).map((value, index) => {
      if (index < lead) return signed('0');
      const exact = exactValue(value);
      return exact === null ? '' : signed(exact);
    }),
    events: replay.events
      .filter((event) => event.candle >= replay.lead && event.candle - from < candles.length)
      .map((event) => ({
        candle: event.candle - from,
        kind: event.kind,
        label: `${event.kind === 'add' ? 'Add' : 'Claim'} ${signed(event.usd).replace(/^\+/, '')}`,
      })),
  };
};

/**
 * The card of one row of the history: a token, a pair, a pool or a single position, with its result. A position's
 * card has the line of its price once its replay has arrived.
 */
export const rowCard = (row: ResultRow, asOf: number, money: Money, replay?: PositionReplay): CardContent | null => {
  const { signed, exactUsd, currency } = writers(money);
  const { subject } = row;
  const net = exactValue(row.netUsd);
  if (net === null) return null;
  const value = signed(net);
  const percent = exactValue(row.netPercent);
  const stats = [
    { label: 'Capital', value: exactUsd(row.capitalUsd) },
    { label: 'Exit value', value: exactUsd(row.exitUsd) },
    { label: 'Fees', value: exactUsd(row.feesUsd) },
    { label: 'Return', value: percent === null ? '—' : (formatChange(percent) ?? '') },
  ];
  const common = { value, loss: value.startsWith('-'), stats, stamp: formatMoment(asOf), currency };
  const closed = `${row.closed} closed ${row.closed === 1 ? 'position' : 'positions'} · ${row.wins} won`;
  if (subject.kind === 'token')
    return { ...common, name: subject.token.symbol, eyebrow: 'Token', title: subject.token.symbol, subtitle: closed };
  if (subject.kind === 'pair') {
    const pair = `${subject.base.symbol} / ${subject.quote.symbol}`;
    return { ...common, name: pair, eyebrow: 'Pair', title: pair, subtitle: closed };
  }
  const { pool } = subject;
  const pair = `${pool.base.symbol} / ${pool.quote.symbol}`;
  const venue = `${protocolOf(pool.identity.protocol)?.name ?? pool.identity.protocol} ${versionLabel(pool.identity.variant)}`;
  if (subject.kind === 'pool')
    return { ...common, name: pair, eyebrow: `Pool · ${venue}`, title: pair, subtitle: closed };
  return {
    ...common,
    name: pair,
    eyebrow: `Closed position · ${formatDay(dayOf(subject.closedAt))}`,
    title: pair,
    subtitle: `${venue} · held ${formatAgePair(subject.heldSeconds)}`,
    ...(replay ? { chart: replayChart(replay, signed) } : {}),
    coins: [pool.base, pool.quote].map((token) => ({ symbol: token.symbol, logo: logoSrc(token.logo) })),
  };
};
