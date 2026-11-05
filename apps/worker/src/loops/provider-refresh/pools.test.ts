import type { PoolRiskRow, PoolRiskTarget } from '@invictus/db';
import type { BudgetState, Deps } from '@invictus/providers';
import { describe, expect, it } from 'vitest';
import { type PoolLocksDeps, refreshPoolLocks } from './pools.ts';

const NOW = Date.UTC(2026, 10, 5, 12);
const state = (over: Partial<BudgetState> = {}): BudgetState => ({
  monthCap: 1000,
  reserve: 0,
  stopShare: 0.9,
  usedBeforeToday: 0,
  usedToday: 0,
  daysLeft: 10,
  ...over,
});
const target = (id: string): PoolRiskTarget => ({
  pool_id: id,
  caip2: 'eip155:8453',
  vm: 'evm',
  pool_ref: id.padStart(40, '0'),
});
const body = (locked: string | null) =>
  JSON.stringify({ data: { attributes: { locked_liquidity_percentage: locked } } });

const world = (answer: (url: string) => { status: number; body?: string }, budget = state()) => {
  const rows = new Map<string, PoolRiskRow>();
  const urls: string[] = [];
  const spent: number[] = [];
  const fetchDeps: Deps = {
    now: () => NOW / 1000,
    fetch: async (url) => {
      urls.push(url);
      const reply = answer(url);
      return { status: reply.status, retryAfterS: undefined, body: new TextEncoder().encode(reply.body ?? '') };
    },
  };
  const pools = ['1', '2', '3'].map(target);
  const deps = (): PoolLocksDeps => ({
    settings: { batch: 10, concurrency: 2, max_age_s: 3600 },
    fetchDeps,
    now: () => NOW,
    targets: async (q) => pools.filter((p) => !rows.has(p.pool_id)).slice(0, q.limit),
    write: async (batch) => {
      for (const r of batch) rows.set(r.poolId, r);
    },
    budget: { state: async () => budget, record: async (c) => void spent.push(c) },
    signal: new AbortController().signal,
  });
  return { rows, urls, spent, deps };
};

describe('refreshPoolLocks', () => {
  it('writes the locked share of each due pool and records the cost', async () => {
    const w = world((url) => ({ status: 200, body: body(url.includes('0002') ? null : '12.5') }));
    const report = await refreshPoolLocks(w.deps());
    expect(report).toEqual({ read: 2, unavailable: 1, cost: 3 });
    expect(w.spent.reduce((a, b) => a + b, 0)).toBe(3);
    expect(w.rows.get('1')).toMatchObject({ source: 'geckoterminal', lockedLiquidityPct: '12.5', findings: {} });
    // A pool with no figure is recorded as unavailable with its reason, never as 0.
    expect(w.rows.get('2')).toMatchObject({
      lockedLiquidityPct: null,
      findings: { unavailable: 'provider reports no lock figure for the pool' },
    });
  });

  it('is safe to run twice: the second pass asks nobody', async () => {
    const w = world(() => ({ status: 200, body: body('0') }));
    await refreshPoolLocks(w.deps());
    const calls = w.urls.length;
    expect(await refreshPoolLocks(w.deps())).toEqual({ read: 0, unavailable: 0, cost: 0 });
    expect(w.urls.length).toBe(calls);
    // A measured zero is data.
    expect(w.rows.get('1')?.lockedLiquidityPct).toBe('0');
  });

  it('stops on a rate limit and writes nothing for the pools it left due', async () => {
    const w = world(() => ({ status: 429 }));
    const report = await refreshPoolLocks(w.deps());
    expect(report.stopped).toBe('rate-limited');
    expect(w.rows.size).toBe(0);
  });

  it('records a server error as unavailable so it does not hold up the pools behind it', async () => {
    const w = world(() => ({ status: 500 }));
    expect(await refreshPoolLocks(w.deps())).toMatchObject({ read: 0, unavailable: 3 });
    expect(w.rows.get('1')).toMatchObject({
      lockedLiquidityPct: null,
      findings: { unavailable: 'status 500', transient: true },
    });
  });

  it('asks nobody when the budget refuses', async () => {
    const w = world(() => ({ status: 200, body: body('1') }), state({ usedBeforeToday: 1000 }));
    expect(await refreshPoolLocks(w.deps())).toMatchObject({ stopped: 'budget', cost: 0 });
    expect(w.urls).toEqual([]);
  });
});
