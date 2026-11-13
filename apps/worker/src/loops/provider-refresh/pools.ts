import { CHAIN_SLUGS, type ChainSlug, chainIdOf, slugOf } from '@invictus/core';
import type { PoolRiskRow, PoolRiskTarget } from '@invictus/db';
import {
  type BudgetState,
  type Deps,
  geckoterminalLockedLiquidity,
  isTransient,
  mayCall,
  sourcesFor,
} from '@invictus/providers';
import { addressText } from './address.ts';
import type { ProviderRefreshSettings } from './run.ts';

const SOURCE = 'geckoterminal';
/** What one call is expected to cost when asking the budget; the real cost is recorded after. */
const EXPECTED_COST = 1;

export type PoolLocksDeps = Readonly<{
  settings: Pick<ProviderRefreshSettings, 'batch' | 'concurrency' | 'max_age_s'>;
  fetchDeps: Deps;
  /** Unix milliseconds. */
  now: () => number;
  targets: (query: {
    source: string;
    caip2: readonly string[];
    olderThan: Date;
    limit: number;
  }) => Promise<readonly PoolRiskTarget[]>;
  write: (rows: readonly PoolRiskRow[]) => Promise<void>;
  budget: Readonly<{ state: () => Promise<BudgetState>; record: (cost: number) => Promise<void> }>;
  signal: AbortSignal;
}>;

export type PoolLocksReport = {
  read: number;
  /** Pools the provider reports no lock figure for, recorded with the reason; asked again after `max_age_s`. */
  unavailable: number;
  stopped?: 'budget' | 'rate-limited';
  cost: number;
};

/**
 * One pass over the pools with no lock reading or the stalest, within the budget, concurrency and batch. A pool whose
 * read gave no figure is written as unavailable with the reason (a missing figure, never 0). Stops at a rate limit,
 * leaving the pool due. Safe to run twice: a pool written is no longer due, and a repeated write is the same row.
 */
export const refreshPoolLocks = async (deps: PoolLocksDeps): Promise<PoolLocksReport> => {
  const report: PoolLocksReport = { read: 0, unavailable: 0, cost: 0 };
  const chains = CHAIN_SLUGS.filter((chain) => sourcesFor('locked-liquidity', chain)[0] === SOURCE);
  const due = await deps.targets({
    source: SOURCE,
    caip2: chains.map((chain) => chainIdOf(chain)),
    olderThan: new Date(deps.now() - deps.settings.max_age_s * 1000),
    limit: deps.settings.batch,
  });
  const state = await deps.budget.state();

  for (let i = 0; i < due.length && !report.stopped; i += deps.settings.concurrency) {
    deps.signal.throwIfAborted();
    const group = due.slice(i, i + deps.settings.concurrency);
    if (!mayCall(state, EXPECTED_COST * group.length, 'security')) {
      report.stopped = 'budget';
      break;
    }
    const answers = await Promise.all(
      group.map(async (target) => ({
        target,
        answered: await geckoterminalLockedLiquidity(
          deps.fetchDeps,
          slugOf(target.caip2) as ChainSlug,
          addressText(target.vm, target.pool_ref),
        ),
      })),
    );
    const rows: PoolRiskRow[] = [];
    // One counter write for the group's whole spend, not one per answer.
    const spent = answers.reduce((sum, { answered }) => sum + answered.cost, 0);
    state.usedToday += spent;
    report.cost += spent;
    await deps.budget.record(spent);
    for (const { target, answered } of answers) {
      const { reading } = answered;
      if ('unavailable' in reading && reading.unavailable === 'rate limited') {
        // A limit says nothing about the pool: the pass ends and nothing is written for it.
        report.stopped = 'rate-limited';
        continue;
      }
      const checkedAt = new Date(deps.now());
      if ('unavailable' in reading) {
        report.unavailable += 1;
        rows.push({
          poolId: target.pool_id,
          source: SOURCE,
          lockedLiquidityPct: null,
          // A failed read is asked again after `max_age_s`; the figure measured before stays until then.
          findings: isTransient(reading.unavailable)
            ? { unavailable: reading.unavailable, transient: true }
            : { unavailable: reading.unavailable },
          checkedAt,
        });
      } else {
        report.read += 1;
        rows.push({
          poolId: target.pool_id,
          source: SOURCE,
          lockedLiquidityPct: reading.value.lockedLiquidityPercent ?? null,
          findings: {},
          checkedAt,
        });
      }
    }
    await deps.write(rows);
  }
  return report;
};
