import { CHAIN_SLUGS, type ChainSlug, chainIdOf, slugOf } from '@invictus/core';
import type { RiskRow, RiskTarget } from '@invictus/db';
import {
  asks,
  type BudgetState,
  type Deps,
  isTransient,
  mayCall,
  readSecurity,
  type SecurityProvider,
} from '@invictus/providers';
import { addressText } from './address.ts';

export type ProviderRefreshSettings = Readonly<{ batch: number; concurrency: number; max_age_s: number }>;

export type ProviderRefreshDeps = Readonly<{
  provider: SecurityProvider;
  settings: ProviderRefreshSettings;
  fetchDeps: Deps;
  /** Unix milliseconds. */
  now: () => number;
  targets: (query: {
    source: string;
    caip2: readonly string[];
    olderThan: Date;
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
  /** Tokens left for a later pass: a limit, a refusal or a server error. */
  deferred: number;
  /** Why the pass ended before its batch was done. */
  stopped?: 'budget' | 'rate-limited';
  cost: number;
};

/** What one call is expected to cost when asking the budget; the real cost is recorded after. */
const EXPECTED_COST = 1;

/**
 * One pass for one provider: the tokens with no check from it or the stalest, read within the budget, concurrency and
 * batch, each written as one `asset.risks` row. Stops at a rate limit or when the budget refuses. Safe to run twice:
 * a token written is no longer due, and a repeated write is the same row.
 */
export const refreshProvider = async (deps: ProviderRefreshDeps): Promise<ProviderRefreshReport> => {
  const { provider, settings } = deps;
  const report: ProviderRefreshReport = { read: 0, unknown: 0, deferred: 0, cost: 0 };
  const chains = CHAIN_SLUGS.filter((chain) => asks(provider, chain));
  const due = await deps.targets({
    source: provider,
    caip2: chains.map((chain) => chainIdOf(chain)),
    olderThan: new Date(deps.now() - settings.max_age_s * 1000),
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
    for (const { target, answered } of answers) {
      state.usedToday += answered.cost;
      report.cost += answered.cost;
      await deps.budget.record(answered.cost);
      const { reading } = answered;
      const checkedAt = new Date(deps.now());
      if ('unavailable' in reading) {
        if (isTransient(reading.unavailable)) {
          report.deferred += 1;
          if (reading.unavailable === 'rate limited') report.stopped = 'rate-limited';
          continue;
        }
        report.unknown += 1;
        rows.push({
          tokenId: target.token_id,
          source: provider,
          verdict: 'unknown',
          buyTaxBps: null,
          sellTaxBps: null,
          findings: { checks: [], unavailable: reading.unavailable },
          checkedAt,
        });
        continue;
      }
      report.read += 1;
      rows.push({ tokenId: target.token_id, source: provider, ...reading.value, checkedAt });
    }
    await deps.write(rows);
  }
  return report;
};
