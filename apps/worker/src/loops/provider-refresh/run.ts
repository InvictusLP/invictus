import { CHAIN_SLUGS, type ChainSlug, chainIdOf, slugOf } from '@invictus/core';
import type { RiskRow, RiskTarget } from '@invictus/db';
import {
  asks,
  type BudgetState,
  type Deps,
  fallbackTo,
  isTransient,
  mayCall,
  readSecurity,
  type SecurityProvider,
} from '@invictus/providers';
import { addressText } from './address.ts';

export type ProviderRefreshSettings = Readonly<{
  batch: number;
  concurrency: number;
  max_age_s: number;
  retry: Readonly<{ base_ms: number; cap_ms: number }>;
  max_attempts: number;
}>;

export type ProviderRefreshDeps = Readonly<{
  provider: SecurityProvider;
  settings: ProviderRefreshSettings;
  fetchDeps: Deps;
  /** Unix milliseconds. */
  now: () => number;
  targets: (query: {
    source: string;
    caip2: readonly string[];
    after: Readonly<Record<string, string>>;
    olderThan: Date;
    now: Date;
    limit: number;
  }) => Promise<readonly RiskTarget[]>;
  write: (rows: readonly RiskRow[]) => Promise<void>;
  budget: Readonly<{ state: () => Promise<BudgetState>; record: (cost: number) => Promise<void> }>;
  signal: AbortSignal;
}>;

export type ProviderRefreshReport = {
  read: number;
  /** Tokens the provider has no answer for, recorded as unknown with the reason. */
  unknown: number;
  /** Tokens whose read failed and will be asked again later, after a delay. */
  deferred: number;
  /** Why the pass ended before its batch was done. */
  stopped?: 'budget' | 'rate-limited';
  cost: number;
};

/** What one call is expected to cost when asking the budget; the real cost is recorded after. */
const EXPECTED_COST = 1;

/**
 * One pass for one provider: the tokens with no check from it or the stalest, read within the budget, concurrency and
 * batch, each written as one `asset.risks` row. A failed read is asked again after a doubling delay, `max_attempts` times, then recorded as unknown. Stops at a rate limit
 * or when the budget refuses. Safe to run twice:
 * a token written is no longer due, and a repeated write is the same row.
 */
export const refreshProvider = async (deps: ProviderRefreshDeps): Promise<ProviderRefreshReport> => {
  const { provider, settings } = deps;
  const report: ProviderRefreshReport = { read: 0, unknown: 0, deferred: 0, cost: 0 };
  // Asked on every token of the chains it owns a field on, and on the chains it follows only for the tokens the owner
  // settled as unknown.
  const after = Object.fromEntries(
    CHAIN_SLUGS.flatMap((chain) => {
      const owner = fallbackTo(provider, chain);
      return owner === undefined ? [] : [[chainIdOf(chain), owner] as const];
    }),
  );
  const chains = CHAIN_SLUGS.filter((chain) => asks(provider, chain) || chainIdOf(chain) in after);
  const due = await deps.targets({
    source: provider,
    caip2: chains.map((chain) => chainIdOf(chain)),
    after,
    olderThan: new Date(deps.now() - settings.max_age_s * 1000),
    now: new Date(deps.now()),
    limit: settings.batch,
  });
  const state = await deps.budget.state();

  for (let i = 0; i < due.length && !report.stopped; i += settings.concurrency) {
    deps.signal.throwIfAborted();
    // The budget is asked once for the whole group, so the group never spends more than it was allowed.
    const group = due.slice(i, i + settings.concurrency);
    if (!mayCall(state, EXPECTED_COST * group.length, 'security')) {
      report.stopped = 'budget';
      break;
    }
    const answers = await Promise.all(
      group.map(async (target) => {
        const slug = slugOf(target.caip2) as ChainSlug;
        return {
          target,
          answered: await readSecurity(deps.fetchDeps, provider, slug, addressText(target.vm, target.address)),
        };
      }),
    );
    const rows: RiskRow[] = [];
    // One counter write for the group's whole spend, not one per answer.
    const spent = answers.reduce((sum, { answered }) => sum + answered.cost, 0);
    state.usedToday += spent;
    report.cost += spent;
    await deps.budget.record(spent);
    for (const { target, answered } of answers) {
      const { reading } = answered;
      const checkedAt = new Date(deps.now());
      if ('unavailable' in reading) {
        const unavailable = { checks: [], unavailable: reading.unavailable };
        const unknown = {
          tokenId: target.token_id,
          source: provider,
          verdict: 'unknown',
          buyTaxBps: null,
          sellTaxBps: null,
          findings: unavailable,
          checkedAt,
        } as const;
        if (!isTransient(reading.unavailable)) {
          report.unknown += 1;
          rows.push({ ...unknown, attempts: 0, retryAt: null });
        } else if (reading.unavailable === 'rate limited') {
          // A limit says nothing about the token: the pass ends and the attempt is not counted.
          report.deferred += 1;
          report.stopped = 'rate-limited';
        } else {
          const attempts = target.attempts + 1;
          const delay = Math.min(settings.retry.cap_ms, settings.retry.base_ms * 2 ** (attempts - 1));
          const last = attempts >= settings.max_attempts;
          report[last ? 'unknown' : 'deferred'] += 1;
          rows.push({ ...unknown, attempts, retryAt: last ? null : new Date(deps.now() + delay) });
        }
        continue;
      }
      report.read += 1;
      rows.push({
        tokenId: target.token_id,
        source: provider,
        ...reading.value,
        checkedAt,
        attempts: 0,
        retryAt: null,
      });
    }
    await deps.write(rows);
  }
  return report;
};
