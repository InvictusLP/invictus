import {
  FIELD_GROUPS,
  formatDueMember,
  type InvictusEnv,
  searchBudgetKey,
  searchMarkKey,
} from '@invictus/contracts/internal';
import { heartbeat, holds, type LivePort, markDue } from '@invictus/data';
import type { ApiSettings } from '../settings.ts';

export type AttentionOptions = {
  readonly port: LivePort;
  readonly env: InvictusEnv;
  readonly now: () => number;
  readonly settings: () => ApiSettings['api.attention'];
};

/** A search result: the pool, its chain (CAIP-2) and when its stored figures were read, in Unix milliseconds. */
export type ShownPool = { readonly chain: string; readonly pool: string; readonly asOfMs: number };

/**
 * The api's part of attention. A viewed pool holds the hot level on its chain by heartbeats; the heartbeat that finds
 * the level not held is a promotion and marks every field group of the pool due now, so what is past its hot bound is
 * read at once. A search that shows a pool whose figures are past their bound marks it the same way, once per pool
 * within `suppressMs` across every process and within a per-user budget. All writes are Redis commands on bounded keys,
 * O(log n) each.
 */
export function createAttention({ port, env, now, settings }: AttentionOptions) {
  const dueNow = (pool: string, at: number) =>
    FIELD_GROUPS.map((group) => ({ member: formatDueMember({ pool, group }), deadline: at }));

  /** Holds the pool hot until `holdMs` from now; marks its groups due now when it was not hot. Returns whether it was. */
  async function heartbeatHot(chain: string, pool: string): Promise<'promoted' | 'held'> {
    const at = now();
    const { holdMs, markBatch } = settings();
    const held = await holds(port, env, 'hot', chain, pool, at);
    await heartbeat(port, env, 'hot', chain, pool, at + holdMs);
    if (held) return 'held';
    await markDue(port, env, chain, dueNow(pool, at), markBatch);
    return 'promoted';
  }

  /**
   * Asks for the due members of the shown pools whose figures are past the bound. The first caller to claim a pool
   * within `suppressMs` marks it; a user past `marksPerMinute` marks no more until the minute ends. Returns the pools
   * this call marked.
   */
  async function markStale(principal: string, shown: readonly ShownPool[]): Promise<string[]> {
    const at = now();
    const { staleAfterMs, suppressMs, marksPerMinute, markBatch } = settings();
    const stale = [
      ...new Map(shown.filter((one) => at - one.asOfMs > staleAfterMs).map((one) => [one.pool, one])).values(),
    ];
    if (stale.length === 0) return [];
    const budget = searchBudgetKey(env, principal);
    await port.command(['SET', budget, '0', 'NX', 'PX', '60000']);
    const used = Number(await port.command(['INCRBY', budget, String(stale.length)]));
    const allowed = stale.slice(0, Math.max(0, marksPerMinute - (used - stale.length)));
    const claimed: ShownPool[] = [];
    for (const one of allowed)
      if ((await port.command(['SET', searchMarkKey(env, one.pool), '1', 'NX', 'PX', String(suppressMs)])) === 'OK')
        claimed.push(one);
    const byChain = new Map<string, ShownPool[]>();
    for (const one of claimed) byChain.set(one.chain, [...(byChain.get(one.chain) ?? []), one]);
    for (const [chain, pools] of byChain)
      await markDue(
        port,
        env,
        chain,
        pools.flatMap(({ pool }) => dueNow(pool, at)),
        markBatch,
      );
    return claimed.map(({ pool }) => pool);
  }

  return { heartbeatHot, markStale, heartbeatMs: () => settings().heartbeatMs };
}

export type Attention = ReturnType<typeof createAttention>;
