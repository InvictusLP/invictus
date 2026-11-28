import type { Member, MemberResult } from '@invictus/chains';
import type { AttentionLevel, InvictusEnv } from '@invictus/contracts/internal';
import { attended, type LivePort, publishPoolDeltas, readPoolFields, readWatermark } from '@invictus/data';
import type { Mismatch, PoolTarget } from '@invictus/db';
import { planFor } from '../refresh/run.ts';

/** The field group verified: what the events keep current for a pool in range. */
const GROUP = 'active-liquidity';
const CHECK_NAME = 'pool_state';

export type AntiEntropyDeps = Readonly<{
  live: LivePort;
  env: InvictusEnv;
  chain: string;
  level: AttentionLevel;
  /** Aborts when the lease is lost; checked before every write. */
  signal: AbortSignal;
  /** Where in the level's pools this pass starts, and how many it takes. */
  offset: number;
  batch: number;
  now: () => number;
  targets: (poolIds: readonly string[]) => Promise<PoolTarget[]>;
  /** Reads every member at `block`; the results are in member order. */
  readAt: (members: readonly Member[], block: number) => Promise<readonly MemberResult[]>;
  record: (
    check: Readonly<{ deployment_id: number; name: string; at_block: string; checked: number }>,
    mismatches: readonly Mismatch[],
  ) => Promise<void>;
}>;

export type AntiEntropyReport = Readonly<{
  /** The pools taken from the level, so the next pass starts after them; 0 once the level is exhausted. */
  taken: number;
  /** Per protocol: pools compared and pools that differed. */
  protocols: Readonly<Record<string, Readonly<{ checked: number; mismatched: number }>>>;
  /** Pools that could not be compared: no read plan, a failed call, or an answer that did not decode. */
  unreadable: number;
  /** The pass was dropped because the indexer's watermark was missing or moved while it ran. */
  skipped: boolean;
}>;

const skipped = (taken: number): AntiEntropyReport => ({ taken, protocols: {}, unreadable: 0, skipped: true });

/**
 * One verification pass over a page of a level's pools on a chain: reads their active-liquidity fields in one Multicall
 * pinned to the indexer's watermark block and compares them with the stored fields. A pool that differs is repaired
 * with the read fields, and each deployment's pass is recorded in `system.checks`. The pass is dropped, writing
 * nothing, when the watermark is missing or moves meanwhile, because the stored fields then may be ahead of the read.
 */
export async function antiEntropyOnce(deps: AntiEntropyDeps): Promise<AntiEntropyReport> {
  const { live, env, chain } = deps;
  const block = await readWatermark(live, env, chain);
  const pools = await attended(live, env, deps.level, chain, deps.now(), deps.offset, deps.batch);
  if (pools.length === 0) return { taken: 0, protocols: {}, unreadable: 0, skipped: false };
  if (block === undefined) return skipped(pools.length);

  const targets = new Map((await deps.targets(pools)).map((target) => [target.pool_id, target]));
  const planned = pools.flatMap((pool) => {
    const target = targets.get(pool);
    const plan = target && planFor(target, GROUP);
    return target && plan ? [{ pool, target, plan }] : [];
  });
  let unreadable = pools.length - planned.length;
  const results =
    planned.length === 0
      ? []
      : await deps.readAt(
          planned.flatMap((p) => p.plan.calls),
          block,
        );
  const fieldNames = ['sqrt_price', 'tick', 'liquidity'] as const;
  const stored = await readPoolFields(
    live,
    env,
    planned.map((p) => p.pool),
    fieldNames,
  );
  if ((await readWatermark(live, env, chain)) !== block) return skipped(pools.length);

  const protocols: Record<string, { checked: number; mismatched: number }> = {};
  const repairs: { pool: string; fields: Record<string, string> }[] = [];
  const byDeployment = new Map<number, { checked: number; mismatches: Mismatch[] }>();
  let offset = 0;
  for (const { pool, target, plan } of planned) {
    const answers = results.slice(offset, offset + plan.calls.length);
    offset += plan.calls.length;
    let read: Record<string, string>;
    try {
      read = plan.decode(
        answers.map((answer) => {
          if (!answer.ok) throw new Error('call failed');
          return answer.data;
        }),
      );
    } catch {
      unreadable++;
      continue;
    }
    const held = stored.get(pool) ?? [];
    const differing = fieldNames.flatMap((field, index) =>
      held[index] === read[field]
        ? []
        : [{ subject: pool, field, stored: held[index] ?? null, onchain: read[field] ?? null }],
    );
    const counts = protocols[target.protocol] ?? { checked: 0, mismatched: 0 };
    protocols[target.protocol] = counts;
    counts.checked++;
    const pass = byDeployment.get(target.deployment_id) ?? { checked: 0, mismatches: [] };
    pass.checked++;
    if (differing.length > 0) {
      counts.mismatched++;
      pass.mismatches.push(...differing);
      repairs.push({ pool, fields: read });
    }
    byDeployment.set(target.deployment_id, pass);
  }

  for (const [deployment_id, pass] of byDeployment) {
    deps.signal.throwIfAborted();
    await deps.record(
      { deployment_id, name: CHECK_NAME, at_block: String(block), checked: pass.checked },
      pass.mismatches,
    );
  }
  deps.signal.throwIfAborted();
  // The repairs of one pass (at most its batch) in one round trip.
  await publishPoolDeltas(
    live,
    env,
    repairs.map(({ pool, fields }) => ({
      pool,
      payload: { writer: 'read', readRev: BigInt(block).toString(), fields },
    })),
  );
  return { taken: pools.length, protocols, unreadable, skipped: false };
}
