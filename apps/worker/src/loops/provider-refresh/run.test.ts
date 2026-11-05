import { chainIdOf } from '@invictus/core';
import type { RiskRow, RiskTarget } from '@invictus/db';
import type { BudgetState, Deps } from '@invictus/providers';
import { describe, expect, it } from 'vitest';
import { type ProviderRefreshDeps, refreshProvider } from './run.ts';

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
const target = (id: string): RiskTarget => ({
  token_id: id,
  caip2: 'eip155:8453',
  vm: 'evm',
  address: id.padStart(40, '0'),
  attempts: 0,
});
const goplusBody = JSON.stringify({
  code: 1,
  message: 'OK',
  result: { [`0x${'1'.padStart(40, '0')}`]: { is_open_source: '1', is_mintable: '0', holder_count: '7' } },
});

/** A world in memory: the tokens due, the rows written, the money spent, and what the provider answers. */
const world = (
  answer: (url: string) => { status: number; body?: string; retryAfterS?: number } | Error,
  budget = state(),
) => {
  const rows = new Map<string, RiskRow>();
  const clock = { at: NOW };
  const tokens = ['1', '2', '3', '4', '5'].map(target);
  const spent: number[] = [];
  const urls: string[] = [];
  const fetchDeps: Deps = {
    now: () => NOW / 1000,
    fetch: async (url) => {
      urls.push(url);
      const reply = answer(url);
      if (reply instanceof Error) throw reply;
      return { status: reply.status, retryAfterS: reply.retryAfterS, body: new TextEncoder().encode(reply.body ?? '') };
    },
  };
  const deps = (over: Partial<ProviderRefreshDeps> = {}): ProviderRefreshDeps => ({
    provider: 'goplus',
    settings: {
      batch: 10,
      concurrency: 2,
      max_age_s: 3600,
      retry: { base_ms: 60_000, cap_ms: 150_000 },
      max_attempts: 3,
    },
    fetchDeps,
    now: () => clock.at,
    targets: async (q) =>
      tokens
        .filter((t) => {
          const row = rows.get(t.token_id);
          return !row || (row.retryAt !== null && row.retryAt <= q.now);
        })
        .map((t) => ({ ...t, attempts: rows.get(t.token_id)?.attempts ?? 0 }))
        .slice(0, q.limit),
    write: async (batch) => {
      for (const r of batch) rows.set(r.tokenId, r);
    },
    budget: { state: async () => budget, record: async (c) => void spent.push(c) },
    signal: new AbortController().signal,
    ...over,
  });
  return { rows, spent, urls, deps, clock };
};

describe('refreshProvider', () => {
  it('asks the owner of each chain a provider follows, and every token only where it owns', async () => {
    const queries: { caip2: readonly string[]; after: Readonly<Record<string, string>> }[] = [];
    const w = world(() => ({ status: 200, body: '{}' }));
    await refreshProvider({
      ...w.deps({ provider: 'geckoterminal' }),
      targets: async (q) => {
        queries.push(q);
        return [];
      },
    });
    expect(queries[0]?.caip2).toContain('eip155:8453');
    expect(queries[0]?.after['eip155:8453']).toBe('goplus');
    // Where it owns the field (HyperEVM) it is asked about every token: no owner to wait for.
    expect(queries[0]?.caip2).toContain(chainIdOf('hyperevm'));
    expect(queries[0]?.after).not.toHaveProperty(chainIdOf('hyperevm'));
  });

  it('reads every due token once, writes its row and records the cost', async () => {
    const w = world(() => ({ status: 200, body: goplusBody }));
    const report = await refreshProvider(w.deps());
    // The fake body answers token 1 only; the other four are recorded as unknown with the reason, never as passed.
    expect(report).toMatchObject({ read: 1, unknown: 4, deferred: 0, cost: 5 });
    expect(w.spent.reduce((a, b) => a + b, 0)).toBe(5);
    expect(w.rows.get('1')).toMatchObject({
      source: 'goplus',
      verdict: 'ok',
      checkedAt: new Date(NOW),
      attempts: 0,
      retryAt: null,
    });
    expect(w.rows.get('2')).toMatchObject({
      verdict: 'unknown',
      buyTaxBps: null,
      findings: { checks: [], unavailable: 'token not known to the provider' },
    });
  });

  it('is safe to run twice: the second pass finds nothing due and asks nobody', async () => {
    const w = world(() => ({ status: 200, body: goplusBody }));
    await refreshProvider(w.deps());
    const calls = w.urls.length;
    const snapshot = JSON.stringify([...w.rows]);
    expect(await refreshProvider(w.deps())).toMatchObject({ read: 0, unknown: 0, cost: 0 });
    expect(w.urls.length).toBe(calls);
    expect(JSON.stringify([...w.rows])).toBe(snapshot);
  });

  it('stops on a rate limit and leaves the token due', async () => {
    const w = world(() => ({ status: 429, retryAfterS: 5 }));
    const report = await refreshProvider(w.deps());
    expect(report.stopped).toBe('rate-limited');
    expect(report.deferred).toBe(2);
    // No attempt is counted against a token for a limit: nothing is written and all five stay due.
    expect(w.rows.size).toBe(0);
    expect((await refreshProvider(w.deps())).deferred).toBe(2);
  });

  it('asks a failed token again after a doubling delay, and gives up after max_attempts', async () => {
    const w = world(() => ({ status: 500 }));
    expect(await refreshProvider(w.deps())).toMatchObject({ read: 0, unknown: 0, deferred: 5 });
    expect(w.rows.get('1')).toMatchObject({ verdict: 'unknown', attempts: 1, retryAt: new Date(NOW + 60_000) });
    // In backoff nobody is asked.
    const calls = w.urls.length;
    expect(await refreshProvider(w.deps())).toMatchObject({ deferred: 0, cost: 0 });
    expect(w.urls.length).toBe(calls);
    // The second delay doubles; the third attempt is the last and ends in a plain unknown.
    w.clock.at = NOW + 60_000;
    await refreshProvider(w.deps());
    expect(w.rows.get('1')).toMatchObject({ attempts: 2, retryAt: new Date(NOW + 60_000 + 120_000) });
    w.clock.at = NOW + 60_000 + 120_000;
    expect(await refreshProvider(w.deps())).toMatchObject({ unknown: 5, deferred: 0 });
    expect(w.rows.get('1')).toMatchObject({
      verdict: 'unknown',
      attempts: 3,
      retryAt: null,
      findings: { unavailable: 'status 500' },
    });
    expect(await refreshProvider(w.deps())).toMatchObject({ cost: 0 });
  });

  it('caps the delay', async () => {
    const w = world(() => ({ status: 500 }), state());
    const settings = {
      batch: 10,
      concurrency: 2,
      max_age_s: 3600,
      retry: { base_ms: 100_000, cap_ms: 150_000 },
      max_attempts: 9,
    };
    await refreshProvider(w.deps({ settings }));
    w.clock.at = NOW + 100_000;
    await refreshProvider(w.deps({ settings }));
    expect(w.rows.get('1')?.retryAt).toEqual(new Date(NOW + 100_000 + 150_000));
  });

  it('never spends past what the budget allows', async () => {
    // Cap 10 with 8 spent today leaves room for 2 calls: one group of two, then it stops.
    const w = world(() => ({ status: 200, body: goplusBody }), state({ monthCap: 10, usedToday: 8, daysLeft: 1 }));
    const report = await refreshProvider(w.deps());
    expect(report.stopped).toBe('budget');
    expect(report.cost).toBe(2);
    expect(w.urls).toHaveLength(2);
  });

  it('makes no call at all when the budget is spent', async () => {
    const w = world(() => ({ status: 200, body: goplusBody }), state({ monthCap: 10, usedBeforeToday: 10 }));
    expect(await refreshProvider(w.deps())).toMatchObject({ stopped: 'budget', cost: 0 });
    expect(w.urls).toEqual([]);
  });

  it('stops when the lease is lost', async () => {
    const w = world(() => ({ status: 200, body: goplusBody }));
    const controller = new AbortController();
    controller.abort(new Error('lease lost'));
    await expect(refreshProvider(w.deps({ signal: controller.signal }))).rejects.toThrow('lease lost');
    expect(w.urls).toEqual([]);
  });
});
