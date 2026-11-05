import type { FiatRateRow } from '@invictus/db';
import type { Deps } from '@invictus/providers';
import { describe, expect, it } from 'vitest';
import { refreshFx } from './fx.ts';

const body = JSON.stringify({
  result: 'success',
  base_code: 'USD',
  time_last_update_unix: 1_793_836_951,
  rates: { EUR: 0.889912, IDR: 18132.167129 },
});
const deps = (status: number): Deps => ({
  now: () => 1_793_900_000,
  fetch: async () => ({ status, retryAfterS: undefined, body: new TextEncoder().encode(status === 200 ? body : '') }),
});
const settings = { tick_ms: 3_600_000, currencies: ['EUR', 'IDR', 'JPY'] };

describe('refreshFx', () => {
  it('writes a row per currency the source has and names the ones it has not', async () => {
    const rows: FiatRateRow[] = [];
    const report = await refreshFx({ settings, fetchDeps: deps(200), write: async (r) => void rows.push(...r) });
    expect(report).toEqual({ source: 'exchangerate-api', written: 2, missing: ['JPY'] });
    expect(rows).toEqual([
      { currency: 'EUR', rate: '0.889912', observedAt: new Date(1_793_900_000_000) },
      { currency: 'IDR', rate: '18132.167129', observedAt: new Date(1_793_900_000_000) },
    ]);
  });

  it('writes nothing and fails loud when no source answers', async () => {
    const rows: FiatRateRow[] = [];
    await expect(
      refreshFx({ settings, fetchDeps: deps(500), write: async (r) => void rows.push(...r) }),
    ).rejects.toThrow(/no fiat rates: exchangerate-api: status 500; frankfurter: status 500; exchange-api: status 500/);
    expect(rows).toEqual([]);
  });
});
