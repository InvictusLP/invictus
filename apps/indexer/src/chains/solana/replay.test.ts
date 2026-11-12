import type { SolanaAccount } from '@invictus/chains';
import { createChainId } from '@invictus/core';
import { raydiumClmmPool } from '@invictus/protocols/tests';
import { describe, expect, it } from 'vitest';
import { createClock } from '../../../tests/sim/clock.ts';
import { createRng } from '../../../tests/sim/rng.ts';
import type { LeasePort } from '../../engine/runtime/lease.ts';
import { defaultRuntimeSettings } from '../../engine/runtime/settings.ts';
import { createSolanaRunner, type SolanaEvent } from './runner.ts';
import { defaultSolanaSettings } from './settings.ts';
import { poolState } from './state.ts';

const chain = createChainId('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp');
const POOL = 'pool';
const { pollMs } = defaultSolanaSettings;
const lease: LeasePort = { acquire: async () => true, renew: async () => true, release: async () => undefined };

/** The real CLMM pool with its square-root price moved up by `version` steps, as the chain would show at that slot. */
const pool = (version: number): SolanaAccount => {
  const data = Uint8Array.from(raydiumClmmPool.data);
  const view = new DataView(data.buffer);
  view.setBigUint64(253, view.getBigUint64(253, true) + BigInt(version) * 1_000_000_000n, true);
  return { owner: raydiumClmmPool.owner, lamports: 1n, data };
};

type Row = Readonly<{ slot: bigint; sqrtPrice: bigint | undefined }>;

/** A store that keeps the row of the highest revision, like `upsertPoolStates`: a lower or equal one loses. */
function store() {
  const rows = new Map<bigint, { revision: bigint; row: Row }>();
  const writes: bigint[] = [];
  return {
    rows,
    writes,
    apply: async (changes: readonly { key: string; slot: number; account: SolanaAccount | null }[]) => {
      for (const change of changes) {
        if (change.account === null) continue;
        const result = poolState({
          poolId: 1n,
          slot: change.slot,
          observedAt: new Date(change.slot * 400),
          pool: change.account,
        });
        if (!result.ok) throw new Error(result.reason);
        const { row } = result;
        const revision = BigInt(row.revision as bigint);
        writes.push(revision);
        const held = rows.get(1n);
        if (held === undefined || held.revision < revision)
          rows.set(1n, { revision, row: { slot: BigInt(row.block_number), sqrtPrice: row.sqrt_price as bigint } });
      }
    },
  };
}

/** One runner over a world whose slot is its version: the same version always reads at the same slot. */
function run(world: { version: number; down: boolean }, apply: ReturnType<typeof store>['apply']) {
  const clock = createClock(createRng(1));
  const events: SolanaEvent[] = [];
  const stopping = new AbortController();
  const done = createSolanaRunner({
    lease,
    clock,
    read: async (keys) => {
      if (world.down) throw new Error('down');
      return { slot: 1_000 + world.version, accounts: keys.map(() => pool(world.version)) };
    },
    watched: async () => [POOL],
    apply,
    settings: {
      runtime: () => defaultRuntimeSettings,
      solana: () => ({ ...defaultSolanaSettings, degradedAfter: 3 }),
      refreshMs: () => 60_000,
    },
    report: (event) => events.push(event),
  })(chain, stopping.signal);
  return {
    clock,
    events,
    stop: async () => {
      stopping.abort();
      return await done;
    },
  };
}

describe('the Solana runner against the pool state it writes', () => {
  it('ends with the same row after a restart and an outage as after an uninterrupted run', async () => {
    const straight = store();
    const reference = { version: 0, down: false };
    const ref = run(reference, straight.apply);
    await ref.clock.advance(1);
    for (let v = 1; v <= 6; v++) {
      reference.version = v;
      await ref.clock.advance(pollMs);
    }
    await ref.stop();

    const interrupted = store();
    const world = { version: 0, down: false };
    const first = run(world, interrupted.apply);
    await first.clock.advance(1);
    for (let v = 1; v <= 3; v++) {
      world.version = v;
      await first.clock.advance(pollMs);
    }
    await first.stop();
    world.down = true;
    world.version = 4;
    const outage = run(world, interrupted.apply);
    await outage.clock.advance(pollMs * 3);
    world.down = false;
    world.version = 5;
    await outage.clock.advance(pollMs);
    world.version = 6;
    await outage.clock.advance(pollMs);
    await outage.stop();

    expect(interrupted.rows.get(1n)).toEqual(straight.rows.get(1n));
    expect(interrupted.rows.get(1n)?.row.slot).toBe(1_006n);
    // A restart reports the pool again at the slot it was already stored at: that write loses, the row does not move.
    expect(interrupted.writes.filter((slot) => slot === 1_003n)).toHaveLength(1);
  });

  it('turns degraded after degradedAfter failed polls and live within one poll of the read coming back', async () => {
    const world = { version: 0, down: false };
    const s = store();
    const r = run(world, s.apply);
    await r.clock.advance(1);
    const outageAt = r.clock.now();
    world.down = true;
    await r.clock.advance(pollMs * 3);
    const degraded = r.events.findIndex((e) => e.type === 'state' && e.to === 'degraded');
    expect(degraded).toBeGreaterThan(-1);
    world.down = false;
    world.version = 1;
    const backAt = r.clock.now();
    await r.clock.advance(pollMs);
    const live = r.events.some((e) => e.type === 'state' && e.from === 'degraded' && e.to === 'live');
    expect(live).toBe(true);
    expect(r.clock.now() - backAt).toBeLessThanOrEqual(pollMs);
    expect(r.clock.now() - outageAt).toBeLessThanOrEqual(pollMs * 4 + 1);
    await r.stop();
  });
});
