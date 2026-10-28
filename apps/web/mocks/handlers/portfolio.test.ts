import { portfolioHistoryPageSchema, portfolioSummarySchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { BUILD_EPOCH } from '../config.ts';
import { generatePools } from '../data/pools.ts';
import { dayNumber, type LedgerPosition } from '../data/portfolio.ts';
import { portfolioHistory, portfolioPerformance, portfolioSummary } from './portfolio.ts';

const now = BUILD_EPOCH;
const day = dayNumber(now) - 1;
const nets = [0n, -900719925474099301n, 900719925474099300n, 900719925474099301n, -1n, 1n, 200n, -201n, 10n, -10n];
const ledger: LedgerPosition[] = generatePools(7, now, nets.length).map((pool, index) => {
  const net = nets[index] ?? 0n;
  return {
    id: `sort-${index}`,
    pool,
    capital: 10_000_000_000_000_000_000n,
    opened: day,
    closed: day,
    days: [{ fees: net > 0n ? net : 0n, hold: net < 0n ? net : 0n, divergence: 0n, inRange: 100 }],
    gasOpen: 0n,
    gasClose: 0n,
    partial: false,
    pricePosition: 50,
    unclaimed: 0n,
  };
});

describe('portfolio result ordering', () => {
  it('selects the eight largest absolute pool results, retaining ties and exact cents', () => {
    const answer = portfolioSummary(ledger, 'healthy', new URLSearchParams(), now);
    expect(answer.status).toBe(200);
    const summary = portfolioSummarySchema.parse(answer.body);
    expect(summary.pools.map((row) => row.netUsd)).toEqual(
      [
        '-9007199254740993.01',
        '9007199254740993.01',
        '9007199254740993.00',
        '-2.01',
        '2.00',
        '0.10',
        '-0.10',
        '-0.01',
      ].map((value) => ({ status: 'exact', value, observedAt: now })),
    );
  });

  it.each([portfolioPerformance, portfolioHistory])('sorts grouped results by signed value in %s', (handler) => {
    const answer = handler(ledger, 'healthy', new URLSearchParams('group=pool'), now);
    expect(answer.status).toBe(200);
    const history = portfolioHistoryPageSchema.parse(answer.body);
    expect(history.rows.map((row) => row.netUsd)).toEqual(
      [
        '9007199254740993.01',
        '9007199254740993.00',
        '2.00',
        '0.10',
        '0.01',
        '0.00',
        '-0.01',
        '-0.10',
        '-2.01',
        '-9007199254740993.01',
      ].map((value) => ({ status: 'exact', value, observedAt: now })),
    );
  });

  it('keeps position history ordered by closing time', () => {
    const positions = ledger.map((position, index) => ({ ...position, opened: day - index, closed: day - index }));
    const answer = portfolioHistory(positions, 'healthy', new URLSearchParams('group=position'), now);
    const history = portfolioHistoryPageSchema.parse(answer.body);
    expect(history.rows.map((row) => row.key)).toEqual(positions.map((position) => position.id));
  });
});
