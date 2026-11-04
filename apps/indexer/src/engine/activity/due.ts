import type { InvictusEnv } from '@invictus/contracts/internal';
import { createRatio, parseRatio, type Ratio } from '@invictus/core';
import {
  type Activity,
  type ActivityClass,
  type ActivityRules,
  classOf,
  type Due,
  GROUP_MODES,
  type LivePort,
  markDue,
  movedBy,
  onSwap,
  type PoolFamily,
  quiet,
} from '@invictus/data';
import type { SwapEvent } from '../indexing/context.ts';
import type { ActivitySettings } from './settings.ts';

const Q192 = 2n ** 192n;

/** Price is the square of the root price; the two token scales cancel in a relative move. */
const priceOf = (sqrtPrice: bigint): Ratio => createRatio(sqrtPrice * sqrtPrice, Q192);

type PoolActivity = { activity: Activity; sqrtPrice: bigint; liquidity: bigint };

/** The activity rules the settings spell out, with the two moves parsed once. */
export const rulesOf = (settings: ActivitySettings): ActivityRules => ({
  ...settings,
  priceMove: parseRatio(settings.priceMove),
  liquidityMove: parseRatio(settings.liquidityMove),
});

/**
 * The activity of the pools a chain follows, in memory: how fast each trades and whether its last swap moved the price
 * or the active liquidity past the rules. A pool is quiet until its first swap, and that swap has nothing to move from.
 */
export class ActivityBook {
  readonly #pools = new Map<string, PoolActivity>();
  readonly #rules: ActivityRules;

  constructor(rules: ActivityRules) {
    this.#rules = rules;
  }

  /** Takes the swaps of a batch in the order they happened. */
  observe(swaps: readonly SwapEvent[]): void {
    const rules = this.#rules;
    for (const { pool, event, sqrtPrice, liquidity } of swaps) {
      const held = this.#pools.get(pool);
      const impact =
        held !== undefined &&
        (movedBy(priceOf(held.sqrtPrice), priceOf(sqrtPrice), rules.priceMove) ||
          movedBy(createRatio(held.liquidity, 1n), createRatio(liquidity, 1n), rules.liquidityMove));
      this.#pools.set(pool, {
        activity: onSwap(held?.activity ?? quiet(event.timeMs), event.timeMs, impact, rules),
        sqrtPrice,
        liquidity,
      });
    }
  }

  /** The class of a pool at `now`; a pool nobody has seen swap is slow. */
  classOf(pool: string, now: number): ActivityClass {
    const held = this.#pools.get(pool);
    return held === undefined ? 'slow' : classOf(held.activity, now, this.#rules);
  }
}

/** A pool of a flushed batch: its row id, the family that says which of its groups events keep current, its last event and its class then. */
export type DueTarget = Readonly<{
  poolId: string;
  family: PoolFamily;
  timeMs: number;
  /** The pool's class at `timeMs`, read from the book before a later batch is observed. */
  activity: ActivityClass;
}>;

/**
 * Marks every `delta` group of the given pools due at the time of their last event plus the bound of their class at that time, once a flush
 * has committed. A group already due earlier keeps its earlier deadline. Returns how many members were added or moved.
 */
export async function markDeltaGroups(
  port: LivePort,
  env: InvictusEnv,
  chain: string,
  targets: readonly DueTarget[],
  settings: ActivitySettings,
): Promise<number> {
  const due: Due[] = [];
  for (const { poolId, family, timeMs, activity } of targets) {
    const deadline = timeMs + settings.deltaWaitMs[activity];
    for (const [group, mode] of Object.entries(GROUP_MODES[family]))
      if (mode === 'delta') due.push({ member: `${poolId}|${group}`, deadline });
  }
  return due.length === 0 ? 0 : markDue(port, env, chain, due, settings.markBatch);
}
