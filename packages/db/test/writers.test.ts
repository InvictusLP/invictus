import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMigrator } from '../src/index.ts';

// ADR-0209: each table has one writing process, and the grants say so. This file holds the table of writers (etl.md
// §1.2) and checks it against the catalog; a new table in these schemas fails here until its writer is named.
const url = process.env.TEST_DATABASE_URL;
if (!url) console.warn('Skipping database integration tests: TEST_DATABASE_URL is unset');

const ROLES = ['api', 'worker', 'indexer', 'console', 'readonly'] as const;
type Role = (typeof ROLES)[number];

// Written by migrations only: no app role holds a write privilege.
const NONE: Role[] = [];
const WRITERS: Record<string, Role[]> = {
  'network.chains': NONE,
  'network.explorers': ['console'],
  'network.blocks': ['indexer'],
  'network.heads': ['indexer', 'worker'], // the indexer the block heights, the worker the gas figures
  'network.rpc_health': ['worker'],
  'network.checkpoints': ['indexer'],
  'network.reorgs': ['indexer'],
  'network.day_blocks': ['worker'],
  'network.event_conflicts': ['indexer'],
  'network.rpc_usage': ['api', 'indexer', 'worker'], // every process counts its own calls
  'network.quarantine': ['indexer'],
  'dex.protocols': NONE,
  'dex.variants': NONE,
  'dex.deployments': NONE,
  'dex.contracts': NONE,
  'dex.hooks': ['console', 'indexer'], // the console only the review columns
  'asset.groups': ['console'],
  'asset.launchpads': ['console'],
  'asset.tokens': ['indexer', 'worker'], // the indexer only inserts a token's identity on first sight
  'asset.metadata': ['worker'],
  'asset.anchors': ['console'],
  'asset.tags': ['worker'],
  'asset.risks': ['worker'],
  'asset.list_entries': ['console', 'worker'],
  'asset.prices': ['indexer', 'worker'], // route prices the indexer, provider legs the worker
  'asset.fiat_rates': ['worker'],
  'asset.supply_exclusions': ['console'],
  'asset.supply_reviews': ['console'],
  'asset.supply_snapshots': ['worker'],
  'market.pairs': ['worker'],
  'market.orientation_changes': ['worker'],
  'market.pools': ['indexer'],
  'market.incentives': ['indexer'],
  'market.pool_state': ['indexer'],
  'market.pool_depth': ['worker'],
  'market.pool_risks': ['worker'],
  'market.pool_cards': ['worker'],
  'market.pool_windows': ['indexer'],
  'market.directory_counts': ['worker'],
  'market.positions': ['indexer'],
  'market.position_values': ['worker'],
  'market.position_ranges': ['indexer'],
  'market.position_bins': ['indexer'],
  'market.limit_orders': ['indexer'],
  'market.limit_order_levels': ['indexer'],
  'market.swaps': ['indexer'],
  'market.position_events': ['indexer'],
  'market.candles_ltf': ['indexer'],
  'market.candles_htf': ['indexer', 'worker'], // the worker only outside the indexer's coverage
  'market.candle_coverage': ['indexer', 'worker'],
  'market.pool_days': ['worker'],
  'market.position_days': ['worker'],
  'system.indexer_lease': ['indexer', 'worker'], // each takes the leases of its own kinds
};

describe.skipIf(!url)('writers', () => {
  const database = `writers_${randomUUID().replaceAll('-', '')}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let db: Kysely<unknown>;

  /** The SQLSTATE a statement fails with as `role`, or null when it succeeds; always rolled back. */
  const as = async (role: Role, statement: string): Promise<string | null> => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL ROLE ${role}`);
      await c.query(statement);
      return null;
    } catch (error) {
      return (error as { code?: string }).code ?? 'unknown';
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  };

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: url });
    await admin.query(`CREATE DATABASE ${database}`);
    await admin.query(`GRANT CONNECT, CREATE ON DATABASE ${database} TO migrator`);
    const testUrl = new URL(url as string);
    testUrl.pathname = `/${database}`;
    pool = new pg.Pool({ connectionString: testUrl.href, max: 2 });
    db = new Kysely({
      dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: testUrl.href, max: 1 }) }),
    });
    expect((await createMigrator(db).migrateToLatest()).error).toBeUndefined();
  }, 60_000);

  afterAll(async () => {
    await db?.destroy();
    await pool?.end();
    if (admin) {
      try {
        await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      } finally {
        await admin.end();
      }
    }
  });

  it('lists a writer for every table of the schemas the indexer and worker write', async () => {
    const { rows } = await pool.query<{ name: string }>(
      `SELECT n.nspname || '.' || c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r', 'p') AND (n.nspname IN ('network', 'dex', 'asset', 'market')
         OR n.nspname || '.' || c.relname = 'system.indexer_lease') ORDER BY 1`,
    );
    expect(rows.map((r) => r.name)).toEqual(Object.keys(WRITERS).sort());
  });

  it('grants write privileges to exactly the writers of each table', async () => {
    const actual: Record<string, Role[]> = {};
    for (const table of Object.keys(WRITERS)) {
      const { rows } = await pool.query<{ role: Role }>(
        `SELECT r AS role FROM unnest($1::text[]) AS r
         WHERE has_any_column_privilege(r, $2, 'INSERT') OR has_any_column_privilege(r, $2, 'UPDATE')
           OR has_table_privilege(r, $2, 'DELETE')`,
        [ROLES, table],
      );
      actual[table] = rows.map((r) => r.role).sort();
    }
    const expected = Object.fromEntries(Object.entries(WRITERS).map(([t, roles]) => [t, [...roles].sort()]));
    expect(actual).toEqual(expected);
  });

  it('refuses the indexer asset.metadata and asset.risks, and the worker market.swaps', async () => {
    expect(await as('indexer', 'INSERT INTO asset.metadata DEFAULT VALUES')).toBe('42501');
    expect(await as('indexer', 'INSERT INTO asset.risks DEFAULT VALUES')).toBe('42501');
    expect(await as('worker', 'INSERT INTO market.swaps DEFAULT VALUES')).toBe('42501');
  });

  it('lets each writer past the privilege check of its own tables and refuses every other role', async () => {
    const wrong: string[] = [];
    for (const [table, writers] of Object.entries(WRITERS)) {
      for (const role of ROLES) {
        // A writer is stopped later, by a constraint of the empty row; anyone else is stopped at the privilege. The
        // console updates dex.hooks' review columns and inserts nothing.
        if (table === 'dex.hooks' && role === 'console') continue;
        const code = await as(role, `INSERT INTO ${table} DEFAULT VALUES`);
        const allowed = code !== '42501';
        if (allowed !== writers.includes(role)) wrong.push(`${role} ${table} -> ${code}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('lets the indexer insert a token by its identity only, and the worker fill the rest', async () => {
    const chain = `INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
      VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000)`;
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(chain);
      await c.query('SAVEPOINT s');
      await c.query('SET LOCAL ROLE indexer');
      await c.query(
        "INSERT INTO asset.tokens (chain_no, vm, standard, address) VALUES (1, 'evm', 'erc20', decode(repeat('01', 20), 'hex'))",
      );
      await expect(
        c.query(
          "INSERT INTO asset.tokens (chain_no, vm, standard, address, symbol) VALUES (1, 'evm', 'erc20', decode(repeat('01', 20), 'hex'), 'X')",
        ),
      ).rejects.toMatchObject({ code: '42501' });
      await c.query('ROLLBACK TO SAVEPOINT s');
      await c.query('SET LOCAL ROLE worker');
      await c.query(
        "INSERT INTO asset.tokens (chain_no, vm, standard, address, symbol) VALUES (1, 'evm', 'erc20', decode(repeat('01', 20), 'hex'), 'X')",
      );
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('lets a second holder take a lease only after it lapses', async () => {
    const take = (holder: string) =>
      `INSERT INTO system.indexer_lease AS l (kind, scope, holder, expires_at)
       VALUES ('indexer', 'base', '${holder}', now() + interval '15 seconds')
       ON CONFLICT (kind, scope) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at
       WHERE l.expires_at < now() RETURNING holder`;
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE indexer');
      expect((await c.query(take('a'))).rows).toEqual([{ holder: 'a' }]);
      expect((await c.query(take('b'))).rows).toEqual([]);
      await c.query("UPDATE system.indexer_lease SET expires_at = now() - interval '1 second'");
      expect((await c.query(take('b'))).rows).toEqual([{ holder: 'b' }]);
      await expect(
        c.query("INSERT INTO system.indexer_lease VALUES ('chain', 'base', 'a', now())"),
      ).rejects.toMatchObject({
        code: '23514',
      });
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('quarantines an event once and keeps what was seen first', async () => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(
        `INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
         VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000)`,
      );
      await c.query('SET LOCAL ROLE indexer');
      const put = (confirmed: boolean) =>
        c.query(
          `INSERT INTO network.quarantine AS q (chain_no, key, reason, raw, receipt_confirmed)
           VALUES (1, '10:0:1', 'unknown abi', '{"topics":[]}', ${confirmed})
           ON CONFLICT (chain_no, key) DO UPDATE SET receipt_confirmed = excluded.receipt_confirmed
           RETURNING first_seen_at`,
        );
      const first = await put(false);
      const second = await put(true);
      expect(second.rows[0]).toEqual(first.rows[0]);
      await c.query('SAVEPOINT s');
      await expect(
        c.query("INSERT INTO network.quarantine (chain_no, key, reason, raw) VALUES (1, 'k', '', '{}')"),
      ).rejects.toMatchObject({ code: '23514' });
      await c.query('ROLLBACK TO SAVEPOINT s');
      await expect(
        c.query("INSERT INTO network.quarantine (chain_no, key, reason, raw) VALUES (1, 'k', 'r', '[]')"),
      ).rejects.toMatchObject({ code: '23514' });
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});
