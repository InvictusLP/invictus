import { getAccounts, getBlockHash, getSignatures, getTransaction, type Transport } from '@invictus/chains';
import type { DB } from '@invictus/db';
import type { Kysely } from 'kysely';
import type { LeasePort } from '../../engine/runtime/lease.ts';
import type { RuntimeSettings } from '../../engine/runtime/settings.ts';
import type { Clock, Runner } from '../../engine/runtime/supervisor.ts';
import { createApply, type FollowedPool, loadFollowedPools } from './apply.ts';
import { createDepthRefresh } from './depth.ts';
import { createSolanaRunner, type SolanaEvent } from './runner.ts';
import type { SolanaSettings } from './settings.ts';
import { createPollingSwapSource } from './source.ts';

export type SolanaChainDeps = Readonly<{
  db: Kysely<DB>;
  chainNo: number;
  transport: Transport;
  lease: LeasePort;
  clock: Clock;
  settings: Readonly<{
    runtime: () => RuntimeSettings;
    solana: () => SolanaSettings;
    refreshMs: () => number;
  }>;
  report: (event: SolanaEvent) => void;
}>;

/**
 * One Solana chain as the supervisor runs it: the registered Raydium CLMM and Meteora pools are followed at
 * `confirmed`, and a changed pool gives its state and its new swaps, read at `finalized` so no fork undoes a stored
 * row. The followed pools are read again every `refreshMs`, newest first, so a pool registered while running joins.
 */
export function createSolanaChain(deps: SolanaChainDeps): Runner {
  const { db, chainNo, transport, clock, settings } = deps;
  let followed: readonly FollowedPool[] = [];
  const source = createPollingSwapSource({
    settings: settings.solana,
    reads: {
      signatures: (address, options) =>
        getSignatures(transport, 'live', address, { commitment: 'finalized', ...options }),
      transaction: (signature, requiredData, expected) =>
        getTransaction(transport, 'live', signature, 'finalized', requiredData, expected),
      block: (slot) => getBlockHash(transport, 'live', slot, 'finalized'),
    },
  });
  const read = async (keys: readonly string[]) =>
    (await getAccounts(transport, 'live', keys, { commitment: 'confirmed' })).accounts;
  const apply = createApply({
    db,
    chainNo,
    pools: () => followed,
    source,
    read,
    depth: createDepthRefresh({
      db,
      read,
      settings: settings.solana,
      now: clock.now,
      report: (pool, reason) => deps.report({ type: 'depth-unavailable', pool, reason }),
    }),
    depthFailed: (error) => deps.report({ type: 'depth-failed', error }),
    now: clock.now,
    retry: {
      clock,
      settings: settings.solana,
      exhausted: (pool, attempts) => deps.report({ type: 'unresolved', pool, attempts }),
    },
    refused: (pool, swaps) =>
      deps.report({ type: 'refused', pool, count: swaps.length, reason: swaps[0]?.reason ?? '' }),
    gap: (pool) => deps.report({ type: 'gap', pool }),
  });
  return createSolanaRunner({
    lease: deps.lease,
    clock,
    settings,
    report: deps.report,
    read: (keys, minSlot) =>
      getAccounts(transport, 'live', keys, { commitment: 'confirmed', ...(minSlot === undefined ? {} : { minSlot }) }),
    watched: async () => {
      followed = await loadFollowedPools(db, chainNo);
      return followed.map((pool) => pool.key);
    },
    apply,
  });
}
