import { portfolioHistoryPageSchema, positionReplaySchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { USD } from '@/lib/fx';
import { BUILD_EPOCH } from '../../../../mocks/config';
import { createMockRuntime } from '../../../../mocks/runtime';
import { rowCard } from './cards';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const history = portfolioHistoryPageSchema.parse(runtime.request('/v1/me/portfolio/history?group=position').body);
const row = history.rows[0];
if (row?.subject.kind !== 'position') throw new Error('A closed position is needed');
const replay = positionReplaySchema.parse(runtime.request(`/v1/me/positions/${row.subject.id}/replay`).body);

describe('replay card results', () => {
  it.each([
    null,
    { status: 'unavailable', reason: 'Not valued' },
    { status: 'stale', value: '9.00', observedAt: BUILD_EPOCH },
  ] as const)('leaves a missing or non-exact result blank at and after opening: %s', (value) => {
    const card = rowCard(row, BUILD_EPOCH, USD, { ...replay, pnlUsd: replay.pnlUsd.map(() => value) });
    const chart = card?.chart;
    if (chart?.kind !== 'candles') throw new Error('Expected replay candles');
    expect(chart.results.slice(0, chart.lead)).toEqual(Array(chart.lead).fill('$0.00'));
    expect(chart.results.slice(chart.lead)).toEqual(Array(chart.results.length - chart.lead).fill(''));
  });

  it('formats exact results at and after opening, including a measured zero', () => {
    const card = rowCard(row, BUILD_EPOCH, USD, {
      ...replay,
      pnlUsd: replay.pnlUsd.map((_, index) => ({
        status: 'exact',
        value: index === replay.lead ? '0.00' : '-1.25',
        observedAt: BUILD_EPOCH,
      })),
    });
    const chart = card?.chart;
    if (chart?.kind !== 'candles') throw new Error('Expected replay candles');
    expect(chart.results[chart.lead]).toBe('$0.00');
    expect(chart.results[chart.lead + 1]).toBe('-$1.25');
  });
});
