import { randomUUID } from 'node:crypto';
import { createMigrator, type DB } from '@invictus/db';
import { uniswap } from '@invictus/protocols';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';

export const CHAIN_NO = 7;

export type TestDatabase = Readonly<{
  /** The database's URL as the superuser, for a process under test that connects on its own. */
  url: string;
  /** The migrator, which owns everything: for seeding and for reading what the indexer wrote. */
  owner: Kysely<DB>;
  /** The connection the indexer process uses: every statement runs as that role. */
  indexer: Kysely<DB>;
  close(): Promise<void>;
}>;

const DEADLOCK = '40P01';

/**
 * Migrates to the latest. A fresh TimescaleDB database starts background jobs that can take a lock a migration step
 * also needs; Postgres then aborts one side as a deadlock victim. Each migration runs in its own transaction, so the
 * aborted step left nothing behind and running again resumes from the last applied one. Any other error is the test's.
 */
async function migrate(db: Kysely<DB>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const { error } = await createMigrator(db as unknown as Kysely<unknown>).migrateToLatest();
    if (!error) return;
    if (attempt === 3 || (error as { code?: string }).code !== DEADLOCK) throw error;
  }
}

/** A migrated database of its own inside the run's Postgres, with one chain, one variant per family and a pair. */
export async function createTestDatabase(url0: string, poolRefs: readonly Buffer[]): Promise<TestDatabase> {
  const name = `indexer_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString: url0 });
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.query(`GRANT CONNECT, CREATE ON DATABASE ${name} TO migrator`);
  const pools: pg.Pool[] = [];
  // `pool.end()` returns before the sockets have closed, so the drop waits for every client to say it has.
  const closing: Promise<void>[] = [];
  const connect = (role?: string) => {
    const target = new URL(url0);
    target.pathname = `/${name}`;
    const pool = new pg.Pool({ connectionString: target.href, max: 2 });
    pool.on('connect', (client) => closing.push(new Promise((resolve) => client.once('end', () => resolve()))));
    if (role) pool.on('connect', (c) => void c.query(`SET ROLE ${role}`));
    pools.push(pool);
    return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  };
  const owner = connect();
  await migrate(owner);
  await sql`
    INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
      VALUES (${CHAIN_NO}, 'eip155:4663', 'robinhood', 'evm', 'Robinhood Chain', 1, 1, 1000)`.execute(owner);
  await sql`INSERT INTO dex.protocols (slug, name) VALUES ('uniswap', 'Uniswap')`.execute(owner);
  await sql`
    INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue, has_hooks)
      VALUES (1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable', false)`.execute(owner);
  await sql`
    INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source)
      VALUES (${CHAIN_NO}, 'evm', 1, 'uniswap-v3', 'test')`.execute(owner);
  const factory = uniswap.deployments.find((entry) => entry.variant === 'v3');
  if (factory === undefined) throw new Error('no v3 deployment in uniswap.deployments');
  await sql`
    INSERT INTO dex.contracts (deployment_id, role, vm, address)
      VALUES (1, 'factory', 'evm', decode(${factory.address.slice(2)}, 'hex'))`.execute(owner);
  await sql`
    INSERT INTO asset.tokens (chain_no, vm, standard, address)
      VALUES (${CHAIN_NO}, 'evm', 'erc20', decode(repeat('11', 20), 'hex')),
             (${CHAIN_NO}, 'evm', 'erc20', decode(repeat('22', 20), 'hex'))`.execute(owner);
  await sql`
    INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
      VALUES (${CHAIN_NO}, 1, 2, 2, 'address_order', 'high', 1)`.execute(owner);
  for (const ref of poolRefs)
    await sql`
      INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id,
        token0_id, token1_id, fee_kind, fee_ppb, tick_spacing)
      VALUES (${CHAIN_NO}, 1, 'tick', 'contract', 1, ${ref}, 1, 1, 2, 'fixed', '3000000', 60)`.execute(owner);
  const url = new URL(url0);
  url.pathname = `/${name}`;
  return {
    url: url.href,
    owner,
    indexer: connect('indexer'),
    close: async () => {
      await Promise.all(pools.filter((pool) => !pool.ended).map((pool) => pool.end()));
      await Promise.all(closing);
      try {
        await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await admin.end();
      }
    },
  };
}
