import type { Kysely } from 'kysely';
import { type MigrationResultSet, Migrator } from 'kysely/migration';
import { migrations } from './migrations/index.ts';

const provider = { getMigrations: async () => migrations };
const beforeDepthValidation = '0025_pool_depth_writer';
const depthValidation = '0026_pool_depth_validate';

// Kysely normally puts every pending migration in one transaction. Keep its session migration lock across the two
// transactions so another runner cannot change the target between them. Each transaction retains Kysely's bookkeeping.
class AppMigrator extends Migrator {
  private readonly db: Kysely<unknown>;

  constructor(db: Kysely<unknown>) {
    super({ db, provider });
    this.db = db;
  }

  private async acrossDepthValidation(
    target: string | undefined,
    run: (migrator: Migrator) => Promise<MigrationResultSet>,
  ): Promise<MigrationResultSet> {
    if (this.db.isTransaction) return { error: new Error('Migration validation requires separate transactions') };
    try {
      return await this.db.connection().execute(async (connection) => {
        const adapter = connection.getExecutor().adapter;
        const lock = { lockTable: 'kysely_migration_lock', lockRowId: 'migration_lock' };
        await adapter.acquireMigrationLock(connection, lock);
        try {
          const migrator = new Migrator({ db: connection, provider });
          const list = await migrator.getMigrations();
          const needsBoundary =
            (target === undefined || (target >= depthValidation && list.some((m) => m.name === target))) &&
            !list.find((m) => m.name === beforeDepthValidation)?.executedAt;
          const first = needsBoundary ? await migrator.migrateTo(beforeDepthValidation) : undefined;
          if (first?.error) return first;
          const result = await run(migrator);
          return first ? { ...result, results: [...(first.results ?? []), ...(result.results ?? [])] } : result;
        } finally {
          await adapter.releaseMigrationLock(connection, lock);
        }
      });
    } catch (error) {
      return { error };
    }
  }

  override migrateToLatest(options?: Parameters<Migrator['migrateToLatest']>[0]): Promise<MigrationResultSet> {
    if (options?.disableTransactions) return Promise.resolve({ error: new Error('Migrations require transactions') });
    return this.acrossDepthValidation(undefined, (migrator) => migrator.migrateToLatest(options));
  }

  override migrateTo(
    target: Parameters<Migrator['migrateTo']>[0],
    options?: Parameters<Migrator['migrateTo']>[1],
  ): Promise<MigrationResultSet> {
    if (options?.disableTransactions) return Promise.resolve({ error: new Error('Migrations require transactions') });
    return this.acrossDepthValidation(typeof target === 'string' ? target : '', (migrator) =>
      migrator.migrateTo(target, options),
    );
  }
}

/** A migrator over the static list of migrations, so nothing is read from disk at run time. */
export const createMigrator = (db: Kysely<unknown>): Migrator => {
  if (db.isTransaction) throw new Error('Migrations require a connection outside a transaction');
  return new AppMigrator(db);
};
export { type ChainBatch, chainTx, type DepthBatch, type Folded } from './chain-tx.ts';
export { upsertPrices } from './queries/asset/prices.ts';
export { upsertCandles } from './queries/market/candles.ts';
export {
  type DepthChangeRow,
  deleteDepthChangesAbove,
  insertDepthChanges,
  type PoolDepthRewind,
  type PoolDepthRow,
  pruneDepthChanges,
  readPoolDepths,
  rewindPoolDepths,
  upsertPoolDepths,
} from './queries/market/pool-depth.ts';
export { upsertPoolStates } from './queries/market/pool-state.ts';
export { type PoolTarget, readPoolTargets } from './queries/market/pool-targets.ts';
export { deletePoolsAbove, type NewPool, registerPools } from './queries/market/pools.ts';
export {
  type CandleKey,
  deleteCandles,
  deleteSwapsAbove,
  latestSwaps,
  type PoolRewind,
  rewindPoolStates,
} from './queries/market/rollback.ts';
export { insertSwaps, type SwapRow } from './queries/market/swaps.ts';
export {
  CasError,
  type CheckpointKey,
  getCheckpoint,
  moveCheckpoint,
  startCheckpoint,
} from './queries/network/checkpoints.ts';
export { acquireLease, type LeaseKey, releaseLease, renewLease } from './queries/network/lease.ts';
export { quarantineEvents } from './queries/network/quarantine.ts';
export { insertCheck, type Mismatch } from './queries/system/checks.ts';
export { insertOutbox } from './queries/system/outbox.ts';
export { claimOutbox, listDispatched, markDispatched, type OutboxRow } from './queries/system/outbox-dispatch.ts';
export { markProcessed } from './queries/system/processed.ts';
export type { DB } from './schema.ts';
