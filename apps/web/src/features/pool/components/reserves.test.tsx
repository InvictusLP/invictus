import { type PoolDetail, poolDetailSchema } from '@invictus/schemas';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type LiveStatus, queryKeys } from '@/api';
import { TooltipProvider } from '@/components/ui/tooltip';
import { DEFAULT_PREFERENCES } from '@/lib/preference-values';
import { BUILD_EPOCH } from '../../../../mocks/config';
import { createMockRuntime } from '../../../../mocks/runtime';
import { poolKeyOf, poolPath } from '../model/listed';
import type { PoolLive } from '../model/live';
import { PoolSection } from './pool-panel';

vi.mock('@/providers/preferences', () => ({ usePreferences: () => DEFAULT_PREFERENCES }));

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const first = runtime.market[0];
if (!first) throw new Error('The mock market is empty');
const seed = poolDetailSchema.parse(runtime.request(poolPath(first.identity)).body);
const exact = (value: string) => ({ status: 'exact' as const, value, observedAt: BUILD_EPOCH });
const unavailable = (reason: string) => ({ status: 'unavailable' as const, reason });
const detail = {
  ...seed,
  pool: {
    ...seed.pool,
    base: { ...seed.pool.base, symbol: 'WETH', decimals: 18 },
    quote: { ...seed.pool.quote, symbol: 'USDG', decimals: 6 },
    priceUsd: exact('1500.25'),
  },
  quotePriceUsd: exact('0.97'),
  reserves: { base: exact('4387650000000000000019'), quote: exact('1276508752148') },
};

function render(input: PoolDetail, live: PoolLive | null = null, status: LiveStatus = 'live', readAt = Date.now()) {
  const data = poolDetailSchema.parse(input);
  const client = new QueryClient();
  client.setQueryData(queryKeys.pool(poolKeyOf(data.pool.identity)), data, { updatedAt: readAt });
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <PoolSection identity={data.pool.identity} detail={data} live={live} status={status} section="overview" />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  const section = html.match(/<section aria-label="Reserves"[^>]*>(.*?)<\/section>/s)?.[1];
  if (!section) throw new Error('Missing reserves');
  return {
    text: section.replace(/<[^>]+>/g, ' '),
    split: section.match(/<svg[^>]*aria-label="([^"]+)"/)?.[1],
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: BUILD_EPOCH * 1000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('pool reserves', () => {
  it('scales each side once before compact display, full precision, valuation and shares', () => {
    const { text, split } = render(detail);
    expect(text).toContain('4.39K');
    expect(text).toContain('4387.650000000000000019');
    expect(text).toContain('1.28M');
    expect(text).toContain('1276508.752148');
    expect(text).toContain('$6,582,571.91250000000002850475');
    expect(text).toContain('$1,238,213.48958356');
    expect(split).toBe('84% WETH and 16% USDG');
  });

  it('follows the server orientation, including the USD price of each token', () => {
    const { pool, reserves } = detail;
    const { text, split } = render({
      ...detail,
      pool: { ...pool, base: pool.quote, quote: pool.base, priceUsd: detail.quotePriceUsd },
      reserves: { base: reserves.quote, quote: reserves.base },
      quotePriceUsd: pool.priceUsd,
    });
    expect(text).toMatch(/1276508\.752148.*\$1,238,213\.48958356.*4387\.650000000000000019.*\$6,582,571/);
    expect(split).toBe('16% USDG and 84% WETH');
  });

  it('does not price a stable symbol from the pool price or derive a split with one side missing', () => {
    const { text, split } = render({ ...detail, quotePriceUsd: unavailable('No USD price') });
    expect(text).toContain('1276508.752148');
    expect(text).toContain('No USD price');
    expect(text).toContain('$6.6M');
    expect(text).not.toContain('$1.2M');
    expect(text).not.toContain('%');
    expect(split).toBeUndefined();
  });

  it('retains stale amounts and their age but never values a stale amount or price as current', () => {
    const stale = (value: string) => ({ status: 'stale' as const, value, observedAt: BUILD_EPOCH - 1800 });
    const { text, split } = render({
      ...detail,
      reserves: { ...detail.reserves, base: stale(detail.reserves.base.value) },
      quotePriceUsd: stale('0.97'),
    });
    expect(text).toContain('4387.650000000000000019');
    expect(text).toContain('30m ago');
    expect(text).toContain('USD price stale');
    expect(text).not.toMatch(/[$%]/);
    expect(split).toBeUndefined();
  });

  it('counts the age from the reading, not from an answer as old as the reading', () => {
    const observedAt = BUILD_EPOCH - 9000;
    const stale = (value: string) => ({ status: 'stale' as const, value, observedAt });
    const old = {
      ...detail,
      asOf: observedAt,
      reserves: { base: stale('4476964228942900559618'), quote: stale('1176644878738') },
      pool: { ...detail.pool, priceUsd: unavailable('No WETH observation') },
      quotePriceUsd: unavailable('No USDG observation'),
    };
    const { text, split } = render(old);
    expect(text.match(/2h ago/g)).toHaveLength(2);
    expect(text).not.toContain('0s ago');
    expect(text).toContain('4476.964228942900559618');
    expect(text).toContain('1176644.878738');
    expect(text).toContain('No WETH observation');
    expect(text).toContain('No USDG observation');
    expect(split).toBeUndefined();
    // A device clock that runs behind the server never makes a reading younger than the server says.
    vi.setSystemTime((observedAt - 60) * 1000);
    expect(render({ ...old, asOf: BUILD_EPOCH }).text.match(/2h ago/g)).toHaveLength(2);
  });

  it('dates a reading once exact when the connection is down, and not while it is up', () => {
    vi.setSystemTime((BUILD_EPOCH + 9000) * 1000);
    expect(render(detail, null, 'disconnected').text.match(/2h ago/g)).toHaveLength(2);
    expect(render(detail, null, 'live').text).not.toContain('ago');
    // A connection that stays up does not carry the reserves: hours after their read they have an age and no worth.
    const { text, split } = render(detail, null, 'live', BUILD_EPOCH * 1000);
    expect(text.match(/2h ago/g)).toHaveLength(2);
    expect(text).not.toMatch(/[$%]/);
    expect(split).toBeUndefined();
  });

  it('does not fall back to the detail or the chart price when the live USD price is missing', () => {
    const { text, split } = render(detail, {
      asOf: BUILD_EPOCH,
      revision: 1,
      price: exact('2000'),
      priceUsd: unavailable('No live USD price'),
      interval: '15m',
      candle: { kind: 'missing', time: BUILD_EPOCH, coverage: 'missing', reason: 'no-data' },
      swaps: [],
      liquidityRevision: 1,
    });
    expect(text).toContain('No live USD price');
    expect(text).not.toContain('$6.6M');
    expect(text).toContain('$1,238,213.48958356');
    expect(split).toBeUndefined();
  });

  it('keeps the reasons for unsupported and unmeasured sides', () => {
    const { text, split } = render({
      ...detail,
      reserves: { base: unavailable('Unsupported'), quote: unavailable('Not measured') },
    });
    expect(text).toContain('Unsupported');
    expect(text).toContain('Not measured');
    expect(text).not.toMatch(/[$%\d]/);
    expect(split).toBeUndefined();
  });

  it('shows the competing amounts in token units without picking one or valuing an unconfirmed reading', () => {
    const { text, split } = render({
      ...detail,
      reserves: {
        base: { ...exact('1'), status: 'provisional', source: 'feed' },
        quote: {
          status: 'disputed',
          observedAt: BUILD_EPOCH,
          values: [
            { value: '2000000', source: 'one' },
            { value: '2000001', source: 'two' },
          ],
        },
      },
    });
    expect(text).toContain('0.000000000000000001');
    expect(text).toContain('feed');
    expect(text).toContain('Disputed');
    expect(text).toContain('2.000000');
    expect(text).toContain('2.000001');
    expect(text).not.toMatch(/[$%]/);
    expect(split).toBeUndefined();
  });

  it('keeps a measured zero separate from a fraction of a cent and an undefined split', () => {
    const { text, split } = render({ ...detail, reserves: { base: exact('0'), quote: exact('1') } });
    expect(text).toContain('$0.00');
    expect(text).toContain('&lt;0.01');
    expect(text).toContain('&lt;$0.01');
    expect(text).toContain('$0.00000097');
    expect(split).toBe('0% WETH and 100% USDG');
    expect(render({ ...detail, reserves: { base: exact('0'), quote: exact('0') } }).split).toBeUndefined();
  });
});
