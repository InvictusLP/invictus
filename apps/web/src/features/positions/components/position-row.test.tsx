import { positionListSchema } from '@invictus/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BUILD_EPOCH } from '../../../../mocks/config';
import { createMockRuntime } from '../../../../mocks/runtime';
import { PositionFees, PositionValue } from './position-row';

vi.mock('@/providers/preferences', async () => {
  const { DEFAULT_PREFERENCES } = await import('@/lib/preference-values');
  return { usePreferences: () => ({ ...DEFAULT_PREFERENCES, flash: false, hideBalances: false }) };
});

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const { positions } = positionListSchema.parse(runtime.request('/v1/me/positions').body);
const position = positions[0];
if (!position) throw new Error('The mock has no position');
const exact = (value: string) => ({ status: 'exact', value, observedAt: BUILD_EPOCH }) as const;
const missing = { status: 'unavailable', reason: 'Not read yet.' } as const;
const ready = {
  ...position,
  pool: {
    ...position.pool,
    base: { ...position.pool.base, decimals: 6, symbol: 'BASE' },
    quote: { ...position.pool.quote, decimals: 6, symbol: 'QUOTE' },
  },
  price: exact('2'),
  valueUsd: exact('8'),
  amounts: { base: '1000000', quote: '6000000' },
  unclaimedUsd: exact('8'),
  unclaimed: { status: 'exact', value: { base: '1000000', quote: '6000000' }, observedAt: BUILD_EPOCH } as const,
};
const show = (cell: ReactNode) =>
  renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{cell}</QueryClientProvider>);

describe('position composition', () => {
  it.each([missing, exact('0'), exact('-1')])(
    'hides the bar for a $status total while keeping both tokens',
    (valueUsd) => {
      const html = show(<PositionValue position={{ ...ready, valueUsd }} />);
      const text = html.replace(/<[^>]*>/g, '');
      expect(html).not.toContain('<rect');
      expect(text).toContain('1 BASE');
      expect(text).toContain('6 QUOTE');
    },
  );

  it.each([PositionValue, PositionFees])('keeps token amounts visible without a price', (Cell) => {
    const html = show(<Cell position={{ ...ready, price: missing }} />);
    const text = html.replace(/<[^>]*>/g, '');
    expect(html).not.toContain('<rect');
    expect(text).toContain('1 BASE');
    expect(text).toContain('6 QUOTE');
  });

  it.each([PositionValue, PositionFees])('draws the known dollar split', (Cell) => {
    expect(show(<Cell position={ready} />)).toContain('width="25%"');
  });
});
