import type { Member, MemberResult } from '@invictus/chains';
import type { InvictusEnv } from '@invictus/contracts/internal';
import { clearFails, type Due, doneDue, failDue, type LivePort, publishPoolDeltas, takeDue } from '@invictus/data';
import type { PoolTarget } from '@invictus/db';
import { uniswap } from '@invictus/protocols';

type RefreshSettings = Readonly<{
  /** Members taken per run. */
  batch: number;
  /** Members due within this many ms are taken early, so a read lands before the figure is stale. */
  lookahead_ms: number;
  /** Delay before a failed member is tried again, doubled per failure up to `cap_ms`. */
  retry: Readonly<{ base_ms: number; cap_ms: number }>;
  max_attempts: number;
  /** Members per script call when removing finished ones. */
  done_batch: number;
}>;

export type RefreshDeps = Readonly<{
  live: LivePort;
  env: InvictusEnv;
  chain: string;
  settings: RefreshSettings;
  now: () => number;
  targets: (poolIds: readonly string[]) => Promise<PoolTarget[]>;
  /** Reads every member at one block; the results are in member order. */
  read: (members: readonly Member[]) => Promise<{ block: number; results: readonly MemberResult[] }>;
}>;

export type RefreshReport = Readonly<{
  taken: number;
  published: number;
  /** Members taken after their deadline had passed. */
  overdue: number;
  failed: number;
  gaveUp: number;
}>;

const MAX_BIGINT = 9_223_372_036_854_775_807n;

export const planFor = (target: PoolTarget, group: string): uniswap.ReadPlan | undefined => {
  if (target.protocol !== 'uniswap' || target.variant !== 'v3' || target.token0 === null || target.token1 === null)
    return undefined;
  const hex = (address: string) => `0x${address}` as const;
  return uniswap.v3ReadPlan(group, {
    pool: hex(target.pool_ref),
    token0: hex(target.token0),
    token1: hex(target.token1),
  });
};

/**
 * One pass over a chain's due members: takes the earliest within the lookahead, reads them in one pinned Multicall,
 * publishes each pool's read fields once under the block as `readRev`, and removes a member only if it was not marked
 * again meanwhile. A member whose plan is missing, whose call failed or whose answer does not decode goes back with
 * a delay, and leaves the queue after `max_attempts`; the others are unaffected.
 */
export async function refreshOnce(deps: RefreshDeps): Promise<RefreshReport> {
  const { live, env, chain, settings } = deps;
  const now = deps.now();
  const taken = await takeDue(live, env, chain, now + settings.lookahead_ms, settings.batch);
  if (taken.length === 0) return { taken: 0, published: 0, overdue: 0, failed: 0, gaveUp: 0 };

  const parsed = taken.map((due) => {
    const [poolId = '', group = ''] = due.member.split('|');
    return { due, poolId, group };
  });
  // A member that is not a pool id the database can hold fails on its own below, not the whole pass.
  const queryable = [...new Set(parsed.map((m) => m.poolId))].filter(
    (id) => /^[0-9]{1,19}$/.test(id) && BigInt(id) <= MAX_BIGINT,
  );
  const targets = new Map((await deps.targets(queryable)).map((target) => [target.pool_id, target]));
  const planned = parsed.map((m) => {
    const target = targets.get(m.poolId);
    return { ...m, plan: target && planFor(target, m.group) };
  });
  const calls: Member[] = planned.flatMap((m) => m.plan?.calls ?? []);
  const { block, results } = calls.length === 0 ? { block: 0, results: [] } : await deps.read(calls);

  const fields = new Map<string, Record<string, string>>();
  const done: Due[] = [];
  const failures: Due[] = [];
  let offset = 0;
  for (const { due, poolId, plan } of planned) {
    const answers = plan ? results.slice(offset, offset + plan.calls.length) : [];
    offset += plan?.calls.length ?? 0;
    try {
      if (!plan || answers.length !== plan.calls.length) throw new Error('no read plan');
      const data = answers.map((answer) => {
        if (!answer.ok) throw new Error('call failed');
        return answer.data;
      });
      fields.set(poolId, { ...fields.get(poolId), ...plan.decode(data) });
      done.push(due);
    } catch {
      failures.push(due);
    }
  }

  // One round trip for every pool the pass read; a repeat of a failed one stores nothing twice.
  const published = (
    await publishPoolDeltas(
      live,
      env,
      [...fields].map(([pool, poolFields]) => ({
        pool,
        payload: { writer: 'read', readRev: BigInt(block).toString(), fields: poolFields },
      })),
    )
  ).filter(Boolean).length;
  await doneDue(live, env, chain, done, settings.done_batch);
  await clearFails(
    live,
    env,
    chain,
    done.map((due) => due.member),
  );
  let gaveUp = 0;
  for (const due of failures) {
    const { outcome } = await failDue(
      live,
      env,
      chain,
      due,
      now,
      { baseMs: settings.retry.base_ms, capMs: settings.retry.cap_ms },
      settings.max_attempts,
    );
    if (outcome === 'gave-up') gaveUp++;
  }
  return {
    taken: taken.length,
    published,
    overdue: taken.filter((due) => due.deadline < now).length,
    failed: failures.length,
    gaveUp,
  };
}
