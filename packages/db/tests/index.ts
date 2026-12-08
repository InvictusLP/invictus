// Test helpers other workspaces import through `@invictus/db/tests`, only from their tests.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { createMigrator } from '../src/index.ts';
import type { DB } from '../src/schema.ts';

const COMPOSE = new URL('../../../infra/compose/compose-base.yaml', import.meta.url);
const ROLES = fileURLToPath(new URL('../bootstrap/roles.sql', import.meta.url));
const SHARED_MEMORY = 256 * 1024 * 1024;

// The image is the one the `postgres` service of infra/compose/compose-base.yaml runs, read from that file so the tests and the
// local stack never drift.
function composeImage(): string {
  const service = /^ {2}postgres:\n((?: {4}.*\n|\n)+)/m.exec(readFileSync(COMPOSE, 'utf8'));
  const image = service?.[1]?.match(/^ {4}image:\s*(\S+)\s*$/m)?.[1];
  if (!image) throw new Error('infra/compose/compose-base.yaml: the postgres service has no image');
  return image;
}

/** One Postgres for a whole run; the roles come from the file compose mounts, applied at init as in compose. */
export async function startPostgres(): Promise<{ url: string; stop: () => Promise<void> }> {
  const container = await new PostgreSqlContainer(composeImage())
    .withDatabase('invictus_test')
    .withUsername('postgres')
    .withSharedMemorySize(SHARED_MEMORY)
    // Tests write every row themselves; TimescaleDB's own jobs (retention, compression) would drop or lock their rows.
    .withCommand(['postgres', '-c', 'timescaledb.max_background_workers=0'])
    .withCopyFilesToContainer([{ source: ROLES, target: '/docker-entrypoint-initdb.d/100_roles.sql' }])
    .start();
  return { url: container.getConnectionUri(), stop: async () => void (await container.stop()) };
}

export type TestDatabase = {
  /** The database's URL as the superuser, for a process under test that connects on its own. */
  url: string;
  /** The migrator role: sees every table, for arranging and checking. */
  owner: Kysely<DB>;
  /** A connection that sets an application role for every statement, as the real process connects. */
  as: (role: 'indexer' | 'worker' | 'api') => Kysely<DB>;
  /** A raw pool on the database, closed with it: `drop` waits until its sockets have closed. */
  pool: (config?: Omit<pg.PoolConfig, 'connectionString'>) => pg.Pool;
  drop: () => Promise<void>;
};

/**
 * Pools whose sockets are all closed before their database is dropped: `pool.end()` resolves before the sockets close,
 * and a drop with FORCE would then end a client that reports it as an unhandled error.
 */
export function poolTracker() {
  const pools: pg.Pool[] = [];
  const closing: Promise<void>[] = [];
  return {
    open(config: pg.PoolConfig): pg.Pool {
      const pool = new pg.Pool(config);
      pool.on('connect', (client) => closing.push(new Promise((resolve) => client.once('end', () => resolve()))));
      pools.push(pool);
      return pool;
    },
    async close(): Promise<void> {
      await Promise.all(pools.filter((pool) => !pool.ended).map((pool) => pool.end()));
      await Promise.all(closing);
    },
  };
}

/** A migrated database of its own inside the run's Postgres, so tests never share rows. */
export async function createTestDatabase(url: string): Promise<TestDatabase> {
  const name = `t_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString: url, max: 1 });
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.query(`GRANT CONNECT, CREATE ON DATABASE ${name} TO migrator`);
  const target = new URL(url);
  target.pathname = `/${name}`;
  const pools = poolTracker();
  const open = (role?: string) => {
    // The role is a startup parameter, so no statement can run before it applies and a bad role fails the connection.
    const pool = pools.open({ connectionString: target.href, max: 4, ...(role && { options: `-c role=${role}` }) });
    return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  };
  const owner = open();
  const migrated = await createMigrator(owner as unknown as Kysely<unknown>).migrateToLatest();
  if (migrated.error) throw migrated.error;
  return {
    url: target.href,
    owner,
    as: open,
    pool: (config = {}) => pools.open({ ...config, connectionString: target.href }),
    drop: async () => {
      await pools.close();
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end();
    },
  };
}
