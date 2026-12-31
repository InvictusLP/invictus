import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createMigrator } from '../../src/index.ts';
import { MIGRATED, poolTracker } from '../index.ts';

// Each table has one writing process, and the grants say so. This file holds the table of writers and checks it
// against the catalog; a new table in these schemas fails here until its writer is named.
const url = inject('databaseUrl');

const ROLES = ['api', 'worker', 'indexer', 'console', 'readonly'] as const;
type Role = (typeof ROLES)[number];

// Written by migrations only: no app role holds a write privilege.
const NONE: Role[] = [];
const WRITERS: Record<string, Role[]> = {
  'network.chains': NONE,
  'network.explorers': ['console'],
  'network.blocks': ['indexer'],
  'network.heads': ['indexer', 'worker'], // by column: the indexer the heights, the worker the gas figures
  'network.rpc_health': ['worker'],
  'network.checkpoints': ['indexer'],
  'network.audit_work': ['indexer'],
  'network.reorgs': ['indexer'],
  'network.day_blocks': ['worker'],
  'network.event_conflicts': ['indexer'],
  'network.rpc_usage': ['api', 'indexer', 'worker'], // every process counts its own calls
  'network.quarantine': ['indexer'],
  'dex.protocols': NONE,
  'dex.variants': NONE,
  'dex.deployments': NONE,
  'dex.contracts': NONE,
  'dex.hooks': ['console', 'indexer'], // the indexer inserts discovery columns, the console updates review columns
  'asset.groups': ['console'],
  'asset.launchpads': ['console'],
  'asset.tokens': ['indexer', 'worker'], // the indexer only inserts a token's identity on first sight
  'asset.metadata': ['worker'],
  'asset.anchors': ['console'],
  'asset.tags': ['worker'],
  'asset.risks': ['worker'],
  'asset.list_entries': ['console', 'worker'],
  // Route prices the indexer, provider legs the worker, in the one row of a token; a trigger skips a write older
  // than the stored observation, so the newer value always wins.
  'asset.usd_observations': ['worker'],
  'market.pool_due': ['indexer', 'worker'], // independent deadlines, acknowledgements and stored facet membership
  'asset.prices': ['indexer', 'worker'],
  'asset.fiat_rates': ['worker'],
  'asset.supply_exclusions': ['console'],
  'asset.supply_reviews': ['console'],
  'asset.supply_due': ['worker'],
  'asset.supply_snapshots': ['worker'],
  'market.pairs': ['indexer', 'worker'], // worker; the indexer inserts a new pool's provisional pair, never updates
  'market.orientation_changes': ['worker'],
  'market.pools': ['indexer'],
  'market.incentives': ['indexer'],
  'market.pool_state': ['indexer'],
  'market.pool_depth': ['indexer'],
  'market.pool_depth_changes': ['indexer'],
  'market.pool_fees': ['worker'],
  'market.pool_invalidations': ['indexer'],
  'market.pool_reserves': ['indexer'],
  'market.pool_risks': ['worker'],
  'market.pool_cards': ['worker'],
  'market.pool_windows': ['indexer'],
  'market.directory_counts': ['worker'],
  'market.positions': ['indexer'],
  'market.position_histories': ['worker'],
  'market.position_values': ['worker'],
  'market.position_ranges': ['indexer'],
  'market.position_bins': ['indexer'],
  'market.limit_orders': ['indexer'],
  'market.limit_order_levels': ['indexer'],
  'market.swap_minutes': ['indexer'],
  'market.swaps': ['indexer'],
  'market.position_events': ['indexer'],
  'market.candles_ltf': ['indexer', 'worker'], // the worker only repairs a range
  'market.candles_htf': ['indexer', 'worker'], // the worker outside the indexer's coverage, or a repaired range
  'market.candle_coverage': ['indexer', 'worker'],
  'market.pool_days': ['indexer', 'worker'], // the indexer only deletes a rolled-back pool's days
  'market.position_days': ['worker'],
  'compliance.sanctioned_addresses': ['worker'],
  'system.indexer_lease': ['indexer', 'worker'], // each takes the leases of its own kinds
};

describe('writers', () => {
  const pools = poolTracker();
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
    await admin.query(`CREATE DATABASE ${database} TEMPLATE ${MIGRATED}`);
    await admin.query(`GRANT CONNECT, CREATE ON DATABASE ${database} TO migrator`);
    const testUrl = new URL(url);
    testUrl.pathname = `/${database}`;
    pool = pools.open({ connectionString: testUrl.href, max: 2 });
    db = new Kysely({
      dialect: new PostgresDialect({ pool: pools.open({ connectionString: testUrl.href, max: 1 }) }),
    });
    expect((await createMigrator(db).migrateToLatest()).error).toBeUndefined();
  }, 60_000);

  afterAll(async () => {
    await pools.close();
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
         OR n.nspname || '.' || c.relname IN ('system.indexer_lease', 'compliance.sanctioned_addresses')) ORDER BY 1`,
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

  it('keeps feed observations and market deadlines with their owners', async () => {
    expect(await as('indexer', 'DELETE FROM asset.usd_observations WHERE false')).toBe('42501');
    expect(await as('indexer', 'UPDATE asset.usd_observations SET after_pool=NULL WHERE false')).toBe('42501');
    expect(await as('worker', 'UPDATE asset.usd_observations SET price_usd=0 WHERE false')).toBe('42501');
    expect(await as('worker', 'UPDATE market.pool_due SET token0_id=1 WHERE false')).toBe('42501');
    expect(await as('worker', 'UPDATE market.pool_due SET window_at=now() WHERE false')).toBe('42501');
    expect(await as('indexer', 'UPDATE market.pool_due SET card_at=now() WHERE false')).toBe('42501');
    expect(await as('worker', 'UPDATE market.pool_due SET revision=0 WHERE false')).toBe('42501');
  });

  it('grants sanctions DELETE separately from INSERT and UPDATE to only the worker', async () => {
    const { rows } = await pool.query<{ role: Role; insert: boolean; update: boolean; delete: boolean }>(
      `
      SELECT r AS role, has_table_privilege(r, 'compliance.sanctioned_addresses', 'INSERT') AS insert,
        has_table_privilege(r, 'compliance.sanctioned_addresses', 'UPDATE') AS update,
        has_table_privilege(r, 'compliance.sanctioned_addresses', 'DELETE') AS delete
      FROM unnest($1::text[]) AS r`,
      [ROLES],
    );
    expect(rows).toEqual(
      ROLES.map((role) => ({ role, insert: role === 'worker', update: role === 'worker', delete: role === 'worker' })),
    );
  });

  it('refuses the indexer asset.metadata and asset.risks, and the worker market.swaps', async () => {
    expect(await as('indexer', 'INSERT INTO asset.metadata DEFAULT VALUES')).toBe('42501');
    expect(await as('indexer', 'INSERT INTO asset.risks DEFAULT VALUES')).toBe('42501');
    expect(await as('worker', 'INSERT INTO market.swaps DEFAULT VALUES')).toBe('42501');
  });

  it('lets the indexer insert a pair but never update or delete one', async () => {
    const { rows } = await pool.query<{ role: Role; insert: boolean; update: boolean; remove: boolean }>(
      `SELECT r AS role, has_table_privilege(r, 'market.pairs', 'INSERT') AS insert,
         has_any_column_privilege(r, 'market.pairs', 'UPDATE') AS update,
         has_table_privilege(r, 'market.pairs', 'DELETE') AS remove
       FROM unnest($1::text[]) AS r WHERE r IN ('indexer', 'worker')`,
      [ROLES],
    );
    expect(Object.fromEntries(rows.map((r) => [r.role, [r.insert, r.update, r.remove]]))).toEqual({
      indexer: [true, false, false],
      worker: [true, true, false],
    });
  });

  it('gives the indexer what the depth fold, the reorg rollback and the prune need, and nothing more', async () => {
    const { rows } = await pool.query<Record<string, boolean>>(
      `SELECT has_table_privilege('indexer', 'market.pool_depth_changes', 'SELECT') AS read_changes,
         has_table_privilege('indexer', 'market.pool_depth_changes', 'INSERT') AS insert_changes,
         has_table_privilege('indexer', 'market.pool_depth_changes', 'DELETE') AS delete_changes,
         has_any_column_privilege('indexer', 'market.pool_depth_changes', 'UPDATE') AS update_changes,
         has_table_privilege('indexer', 'market.pool_depth', 'SELECT') AS read_depth,
         has_table_privilege('indexer', 'market.pool_depth', 'DELETE') AS delete_depth`,
    );
    expect(rows[0]).toEqual({
      read_changes: true,
      insert_changes: true,
      delete_changes: true,
      update_changes: false,
      read_depth: true,
      delete_depth: true,
    });
  });

  it('lets each writer past the privilege check of its own tables and refuses every other role', async () => {
    const wrong: string[] = [];
    for (const [table, writers] of Object.entries(WRITERS)) {
      // Row-level security refuses an empty row; tested by kind (the lease) and by source (coverage) in their own tests.
      if (table === 'system.indexer_lease' || table === 'market.candle_coverage') continue;
      // Only the invalidation trigger inserts a pool here; its two writers each update their own columns.
      if (table === 'market.pool_due') {
        for (const role of ROLES) {
          expect(await as(role, `INSERT INTO ${table} DEFAULT VALUES`)).toBe('42501');
          const own = (column: string) => as(role, `UPDATE ${table} SET ${column}=now() WHERE false`);
          expect(await own('price_at')).toBe(role === 'worker' ? null : '42501');
          expect(await own('window_at')).toBe(role === 'indexer' ? null : '42501');
        }
        continue;
      }
      for (const role of ROLES) {
        // A writer is stopped later, by a constraint of the empty row; anyone else is stopped at the privilege.
        // A role that only updates (the console on dex.hooks) cannot insert.
        if (table === 'dex.hooks' && role === 'console') {
          expect(await as(role, `INSERT INTO ${table} DEFAULT VALUES`)).toBe('42501');
          continue;
        }
        // The indexer only deletes a rolled-back pool's days.
        if (table === 'market.pool_days' && role === 'indexer') {
          expect(await as(role, `INSERT INTO ${table} DEFAULT VALUES`)).toBe('42501');
          expect(await as(role, `DELETE FROM ${table} WHERE false`)).toBeNull();
          continue;
        }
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

  const CHAIN = `INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
    VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000)`;

  /** Runs `body` in a transaction that is always rolled back; `refused` returns the SQLSTATE of a failing statement. */
  const inRolledBack = async (body: (c: pg.PoolClient, refused: (sql: string) => Promise<string>) => Promise<void>) => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await body(c, async (sql) => {
        await c.query('SAVEPOINT refused');
        try {
          await c.query(sql);
          return 'none';
        } catch (error) {
          return (error as { code?: string }).code ?? 'unknown';
        } finally {
          await c.query('ROLLBACK TO SAVEPOINT refused');
        }
      });
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  };

  it('splits network.heads by column between the indexer and the worker', async () => {
    await inRolledBack(async (c, refused) => {
      await c.query(CHAIN);
      const upsert = (columns: string, values: string, set: string) =>
        `INSERT INTO network.heads (chain_no, ${columns}) VALUES (1, ${values})
         ON CONFLICT (chain_no) DO UPDATE SET ${set} = excluded.${set}`;
      await c.query('SET LOCAL ROLE indexer');
      for (let i = 0; i < 2; i++)
        await c.query(upsert('latest_block, safe_block, finalized_block', '30, 20, 10', 'latest_block'));
      expect(await refused('UPDATE network.heads SET gas_price = 9')).toBe('42501');
      await c.query('RESET ROLE');
      await c.query('SET LOCAL ROLE worker');
      for (let i = 0; i < 2; i++) await c.query(upsert('gas_price', '5', 'gas_price'));
      expect(await refused('UPDATE network.heads SET latest_block = 31')).toBe('42501');
    });
  });

  it('lets the api withdraw a consent but never rewrite what was accepted', async () => {
    await inRolledBack(async (c, refused) => {
      await c.query('SET LOCAL ROLE api');
      expect(await refused('UPDATE users.consents SET text_version = $$v2$$')).toBe('42501');
      expect(await refused('UPDATE users.consents SET kind = $$terms$$')).toBe('42501');
      expect(await refused('UPDATE users.consents SET given_at = now()')).toBe('42501');
      expect(await refused('UPDATE users.consents SET withdrawn_at = now()')).toBe('none');
    });
  });

  it('keeps the review columns of a hook the console only, and the discovery columns the indexer only', async () => {
    await inRolledBack(async (c, refused) => {
      await c.query(CHAIN);
      await c.query(
        `INSERT INTO dex.protocols (protocol_id, slug, name) OVERRIDING SYSTEM VALUE VALUES (1, 'uniswap', 'Uniswap');
         INSERT INTO dex.variants (variant_id, protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
           OVERRIDING SYSTEM VALUE VALUES (1, 1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
         INSERT INTO dex.deployments (deployment_id, chain_no, vm, variant_id, slug, official_source)
           OVERRIDING SYSTEM VALUE VALUES (1, 1, 'evm', 1, 'base', 'docs');
         INSERT INTO dex.hooks (deployment_id, address, permissions, returns_delta)
           VALUES (1, decode(repeat('02', 20), 'hex'), 0, false);`,
      );
      await c.query('SET LOCAL ROLE console');
      expect(await refused("UPDATE dex.hooks SET review = 'allowed', findings = '{}', reviewed_at = now()")).toBe(
        'none',
      );
      expect(await refused('UPDATE dex.hooks SET permissions = 0')).toBe('42501');
      await c.query('RESET ROLE');
      await c.query('SET LOCAL ROLE indexer');
      const insert = (columns: string) =>
        `INSERT INTO dex.hooks (${columns}) VALUES (1, decode(repeat('01', 20), 'hex'), 0, false${columns.includes('review') ? ", 'allowed'" : ''})`;
      expect(await refused(insert('deployment_id, address, permissions, returns_delta, review'))).toBe('42501');
      expect(await refused(insert('deployment_id, address, permissions, returns_delta'))).toBe('none');
      expect(await refused('UPDATE dex.hooks SET permissions = 0')).toBe('42501');
    });
  });

  it('shows each process only the leases of its own kinds', async () => {
    await inRolledBack(async (c, refused) => {
      await c.query(
        `INSERT INTO system.indexer_lease (kind, scope, holder, expires_at) VALUES
         ('indexer', 'base', 'a', now() + interval '15 seconds'), ('refresh', 'base', 'w', now() + interval '15 seconds')`,
      );
      await c.query('SET LOCAL ROLE worker');
      expect((await c.query('SELECT kind FROM system.indexer_lease')).rows).toEqual([{ kind: 'refresh' }]);
      expect((await c.query("UPDATE system.indexer_lease SET holder = 'x' WHERE kind = 'indexer'")).rowCount).toBe(0);
      expect(await refused("INSERT INTO system.indexer_lease VALUES ('indexer', 'bsc', 'w', now())")).toBe('42501');
      await c.query('RESET ROLE');
      await c.query('SET LOCAL ROLE indexer');
      expect((await c.query('SELECT kind FROM system.indexer_lease')).rows).toEqual([{ kind: 'indexer' }]);
      expect(await refused("INSERT INTO system.indexer_lease VALUES ('refresh', 'bsc', 'a', now())")).toBe('42501');
    });
  });

  it('keeps the newer price when the indexer and the worker write the same token', async () => {
    await inRolledBack(async (c) => {
      await c.query(CHAIN);
      await c.query(
        "INSERT INTO asset.tokens (token_id, chain_no, vm, standard, address, decimals) OVERRIDING SYSTEM VALUE VALUES (1, 1, 'evm', 'erc20', decode(repeat('01', 20), 'hex'), 18)",
      );
      const write = (price: string, at: string) =>
        c.query(
          `INSERT INTO asset.prices AS p (token_id, price_usd, state, observed_at) VALUES (1, ${price}, 'exact', '${at}')
           ON CONFLICT (token_id) DO UPDATE SET price_usd = excluded.price_usd, observed_at = excluded.observed_at`,
        );
      const price = async () => (await c.query('SELECT price_usd::text AS p FROM asset.prices')).rows[0]?.p;
      await c.query('SET LOCAL ROLE worker');
      await write('2', '2026-01-01T00:00:10Z');
      await c.query('RESET ROLE');
      await c.query('SET LOCAL ROLE indexer');
      await write('1', '2026-01-01T00:00:05Z'); // older: skipped
      expect(await price()).toBe('2');
      await write('3', '2026-01-01T00:00:20Z'); // newer: applied
      expect(await price()).toBe('3');
      await c.query('RESET ROLE');
      await c.query('SET LOCAL ROLE worker');
      await write('2', '2026-01-01T00:00:10Z'); // older again: skipped
      expect(await price()).toBe('3');
    });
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
