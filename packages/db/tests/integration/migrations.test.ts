import { Kysely, PostgresDialect } from 'kysely';
import { Migrator, NO_MIGRATIONS } from 'kysely/migration';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createMigrator } from '../../src/index.ts';
import { SCHEMAS } from '../../src/migrations/0001_foundation.ts';
import { migrations } from '../../src/migrations/index.ts';

// Runs against a real Postgres 18 with TimescaleDB whose roles come from bootstrap/roles.sql (infra/compose/compose-base.yaml).
const url = inject('databaseUrl');

const SLOW = 120_000;
const TABLES: Record<string, number> = {
  network: 12,
  dex: 5,
  asset: 15,
  market: 30,
  console: 4,
  users: 10,
  wallet: 2,
  settings: 6,
  portfolio: 9,
  social: 6,
  execution: 14,
  alert: 4,
  reward: 12,
  compliance: 3,
  system: 10,
  content: 3,
  audit: 3,
};
const COMPRESSED = [
  'asset.supply_snapshots',
  'market.candles_htf',
  'market.candles_ltf',
  'market.pool_days',
  'market.position_days',
  'market.position_events',
  'market.swap_minutes',
  'market.swaps',
];
// Every table in use that migrating 0070 down changes or drops.
const UNDONE_BY_0070 = [
  'market.pool_due',
  'market.pairs',
  'market.swap_minutes',
  'asset.usd_observations',
  'asset.prices',
  'asset.tokens',
  'asset.supply_snapshots',
  'asset.supply_due',
];
const APPEND_ONLY = [
  'asset.supply_reviews',
  'audit.log',
  'compliance.screenings',
  'market.orientation_changes',
  'market.position_ranges',
  'network.event_conflicts',
  'network.reorgs',
  'portfolio.ledger',
  'reward.entries',
  'system.check_mismatches',
  'system.checks',
  'system.settings_history',
];
// Small reference tables, written by migrations or maintainers and never deleted from: a foreign key to one needs no
// index. Every other foreign key has an index led by its first column.
const REFERENCE_TABLES = [
  'asset.groups',
  'asset.launchpads',
  'console.maintainers',
  'dex.deployments',
  'dex.variants',
  'network.chains',
];
// A timestamptz is named for what happened (_at), a deadline (_until) or a block's time (_time); these few are
// series keys. A date is named _on or day.
const TIME_NAME = /_(at|until|time)$|^(as_of|bucket|day|sign_by)$/;
const DATE_NAME = /_on$|^day$/;
const APP_ROLES = ['api', 'worker', 'indexer', 'console', 'readonly'];
const ALICE = '01900000-0000-7000-8000-00000000000a';
const BOB = '01900000-0000-7000-8000-00000000000b';

// One row in every append-only table, with what it references. Run as the superuser, inside a rolled-back transaction.
const FIXTURE = `
INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
  VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000);
INSERT INTO dex.protocols (protocol_id, slug, name) OVERRIDING SYSTEM VALUE VALUES (1, 'uniswap', 'Uniswap');
INSERT INTO dex.variants (variant_id, protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
  OVERRIDING SYSTEM VALUE VALUES (1, 1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
INSERT INTO dex.deployments (deployment_id, chain_no, vm, variant_id, slug, official_source)
  OVERRIDING SYSTEM VALUE VALUES (1, 1, 'evm', 1, 'base', 'docs');
INSERT INTO asset.tokens (token_id, chain_no, vm, standard, address, decimals) OVERRIDING SYSTEM VALUE VALUES
  (1, 1, 'evm', 'erc20', decode(repeat('01', 20), 'hex'), 18), (2, 1, 'evm', 'erc20', decode(repeat('02', 20), 'hex'), 6);
INSERT INTO market.pairs (pair_id, chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence,
  registry_version) OVERRIDING SYSTEM VALUE VALUES (1, 1, 1, 2, 2, 'address_order', 'low', 1);
INSERT INTO market.pools (pool_id, chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id,
  token0_id, token1_id, fee_kind, fee_ppb, tick_spacing) OVERRIDING SYSTEM VALUE
  VALUES (1, 1, 1, 'tick', 'contract', 1, decode(repeat('03', 20), 'hex'), 1, 1, 2, 'fixed', 3000000, 60);
INSERT INTO market.positions (position_id, chain_no, variant_id, position_model, pool_id, position_ref, owner, status,
  block_number) OVERRIDING SYSTEM VALUE VALUES (1, 1, 1, 'nft', 1, '\\x01', decode(repeat('04', 20), 'hex'), 'open', 1);
INSERT INTO console.maintainers (id, name, login, role) VALUES ('${ALICE}', 'Ops', 'ops@example', 'admin');
INSERT INTO users.principals (id) VALUES ('${ALICE}');
INSERT INTO wallet.wallets (id, principal_id, vm, address, kind, origin)
  VALUES ('${ALICE}', '${ALICE}', 'evm', decode(repeat('04', 20), 'hex'), 'embedded', 'created');
INSERT INTO portfolio.holdings (id, principal_id, wallet_id, position_id, status, opened_at)
  VALUES ('${ALICE}', '${ALICE}', '${ALICE}', 1, 'open', now());
INSERT INTO portfolio.ledger (principal_id, holding_id, kind, token_id, amount, value_state, chain_no, occurred_at)
  VALUES ('${ALICE}', '${ALICE}', 'open', 1, 1, 'unavailable', 1, now());
INSERT INTO market.position_ranges (position_id, from_block, range_lower, range_upper, cause, occurred_at)
  VALUES (1, 1, -60, 60, 'open', now());
INSERT INTO market.orientation_changes (pair_id, old_quote_id, new_quote_id, registry_version) VALUES (1, 1, 2, 2);
INSERT INTO network.reorgs (chain_no, from_block, depth, rows_removed) VALUES (1, 10, 2, 0);
INSERT INTO network.event_conflicts (chain_no, source, block_number, tx_index, event_index, delivered)
  VALUES (1, 'rpc', 10, 0, 0, '{}');
INSERT INTO asset.supply_reviews (token_id, evidence, set_by) VALUES (1, 'no locks', '${ALICE}');
INSERT INTO compliance.screenings (vm, address, purpose, matched)
  VALUES ('evm', decode(repeat('04', 20), 'hex'), 'link', false);
INSERT INTO reward.entries (principal_id, kind, amount) VALUES ('${ALICE}', 'points_trading', 1);
INSERT INTO system.checks (deployment_id, name, at_block, checked, mismatches) VALUES (1, 'pool_state', 1, 1, 1);
INSERT INTO system.check_mismatches (check_id, subject, field) SELECT id, 'pool:1', 'tick' FROM system.checks;
INSERT INTO system.settings_history (key, revision, value, changed_by, reason) VALUES ('api.runtime', 1, '{}', '${ALICE}', 'test');
INSERT INTO audit.log (actor_kind, action, prev_hash, hash)
  VALUES ('system', 'test', decode(repeat('00', 32), 'hex'), decode(repeat('01', 32), 'hex'));
`;

describe('migrations', () => {
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const db = new Kysely<unknown>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: url, max: 1 }) }),
  });
  const migrator = createMigrator(db);
  const ours = [...SCHEMAS];

  const schemaCount = async () =>
    (
      await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM pg_namespace WHERE nspname = ANY ($1)', [
        [...ours, 'types'],
      ])
    ).rows[0]?.n;

  /** Runs `body` on one connection in a transaction that is always rolled back. */
  const inTransaction = async <T>(body: (c: pg.PoolClient) => Promise<T>): Promise<T> => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      return await body(c);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  };

  /** The SQLSTATE a statement fails with as `role`, or null when it succeeds; the statement's effects are undone. */
  const failsWith = async (c: pg.PoolClient, role: string, statement: string, principal = ALICE) => {
    await c.query('SAVEPOINT attempt');
    try {
      await c.query(`SET LOCAL ROLE ${role}`);
      await c.query("SELECT set_config('app.principal_id', $1, true)", [principal]);
      await c.query(statement);
      return null;
    } catch (error) {
      return (error as { code?: string }).code ?? 'unknown';
    } finally {
      await c.query('ROLLBACK TO SAVEPOINT attempt');
    }
  };

  beforeAll(async () => {
    const reset = await migrator.migrateTo(NO_MIGRATIONS);
    expect(reset.error).toBeUndefined();
    expect(await schemaCount()).toBe(0);
    const up = await migrator.migrateToLatest();
    expect(up.error).toBeUndefined();
  }, SLOW);

  afterAll(async () => {
    await db.destroy();
    await pool.end();
  });

  it('creates every schema and table', async () => {
    expect(await schemaCount()).toBe(ours.length + 1);
    const { rows } = await pool.query<{ schema: string; n: number }>(
      `SELECT n.nspname AS schema, count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r', 'p') AND n.nspname = ANY ($1) GROUP BY 1`,
      [ours],
    );
    expect(Object.fromEntries(rows.map((r) => [r.schema, r.n]))).toEqual(TABLES);
  });

  it('enables and forces row-level security on every table carrying principal_id', async () => {
    const { rows } = await pool.query<{ name: string; enabled: boolean; forced: boolean; policies: number }>(
      `SELECT n.nspname || '.' || c.relname AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
         (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'principal_id' AND NOT a.attisdropped
       WHERE c.relkind IN ('r', 'p') AND n.nspname = ANY ($1)`,
      [ours],
    );
    expect(rows.length).toBeGreaterThan(40);
    expect(rows.filter((r) => !r.enabled || !r.forced || r.policies === 0)).toEqual([]);
  });

  it('lets only the api role take a bounded page of Telegram delivery details', async () => {
    await inTransaction(async (c) => {
      const query = 'SELECT * FROM alert.telegram_delivery_details(51, NULL)';
      for (const role of [...APP_ROLES, 'signer']) {
        expect(await failsWith(c, role, query), role).toBe(role === 'api' ? null : '42501');
      }
      const { rows } = await c.query(
        "SELECT prosecdef, proconfig FROM pg_proc WHERE oid='alert.telegram_delivery_details(integer,uuid)'::regprocedure",
      );
      expect(rows).toEqual([{ prosecdef: true, proconfig: ['search_path=pg_catalog, pg_temp'] }]);
    });
  });

  it('has no cascading foreign key but the worker-derived children of a pool', async () => {
    const { rows } = await pool.query(
      `SELECT conrelid::regclass::text AS name FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
       WHERE c.contype = 'f' AND n.nspname = ANY ($1) AND 'c' IN (c.confdeltype, c.confupdtype)
       ORDER BY 1`,
      [ours],
    );
    expect(rows.map((row) => row.name)).toEqual(['market.pool_cards', 'market.pool_risks', 'market.pool_windows']);
  });

  /** The columns of our tables, with their type as Postgres prints it. */
  const columns = async () =>
    (
      await pool.query<{ name: string; type: string; base: string }>(
        `SELECT n.nspname || '.' || c.relname || '.' || a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
           format_type(coalesce(nullif(t.typbasetype, 0), a.atttypid), NULL) AS base
         FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_type t ON t.oid = a.atttypid
         WHERE c.relkind IN ('r', 'p') AND n.nspname = ANY ($1) AND a.attnum > 0 AND NOT a.attisdropped`,
        [ours],
      )
    ).rows;

  it('names schemas, tables and columns in snake_case, none of them an SQL keyword', async () => {
    const bad = (await columns()).filter((c) => !/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(c.name));
    expect(bad).toEqual([]);
    const keywords = await pool.query(
      `SELECT c.relname, a.attname FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_get_keywords() k ON k.word IN (a.attname, c.relname)
       WHERE n.nspname = ANY ($1) AND a.attnum > 0 AND (k.catcode <> 'U' OR k.word = 'type')`,
      [ours],
    );
    expect(keywords.rows).toEqual([]);
  });

  it('keeps to the agreed types and names a column by its type', async () => {
    const all = await columns();
    // No binary floating point (IEEE 754) for amounts or figures, no money, no length-capped strings, no timestamp
    // without a time zone, no json: numeric or a types domain, text with a check, timestamptz, jsonb.
    const banned = /^(real|double precision|money|character varying|character|timestamp without time zone|json)\b/;
    expect(all.filter((c) => banned.test(c.base)).map((c) => c.name)).toEqual([]);
    const column = (c: { name: string }) => c.name.split('.')[2] ?? '';
    expect(
      all.filter((c) => c.base === 'timestamp with time zone' && !TIME_NAME.test(column(c))).map((c) => c.name),
    ).toEqual([]);
    expect(all.filter((c) => c.base === 'date' && !DATE_NAME.test(column(c))).map((c) => c.name)).toEqual([]);
    expect(
      all.filter((c) => column(c).endsWith('_at') && c.base !== 'timestamp with time zone').map((c) => c.name),
    ).toEqual([]);
    // A USD figure is numeric and ends in _usd.
    const numeric = (c: { base: string }) => c.base === 'numeric' || c.base === 'numeric[]';
    expect(
      all
        .filter((c) => (numeric(c) && /(^|_)usd_/.test(column(c))) || (column(c).endsWith('_usd') && !numeric(c)))
        .map((c) => c.name),
    ).toEqual([]);
  });

  it('indexes every foreign key but those to small reference tables', async () => {
    const { rows } = await pool.query<{ name: string }>(
      `SELECT k.conname AS name FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE k.contype = 'f' AND n.nspname = ANY ($1) AND NOT k.confrelid::regclass::text = ANY ($2)
         AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indkey[0] = k.conkey[1])`,
      [ours, REFERENCE_TABLES],
    );
    expect(rows).toEqual([]);
  });

  it('makes hypertables with compression and retention', async () => {
    const tables = await pool.query<{ name: string; compressed: boolean }>(
      `SELECT hypertable_schema || '.' || hypertable_name AS name, compression_enabled AS compressed
       FROM timescaledb_information.hypertables ORDER BY 1`,
    );
    expect(tables.rows.filter((r) => r.compressed).map((r) => r.name)).toEqual(COMPRESSED);
    expect(tables.rows.map((r) => r.name)).toEqual([...COMPRESSED.slice(0, 1), 'audit.log', ...COMPRESSED.slice(1)]);
    const retention = await pool.query<{ name: string; drop_after: string }>(
      `SELECT hypertable_schema || '.' || hypertable_name AS name, config ->> 'drop_after' AS drop_after
       FROM timescaledb_information.jobs WHERE proc_name = 'policy_retention' ORDER BY 1`,
    );
    expect(retention.rows).toEqual([
      { name: 'audit.log', drop_after: '2 years' },
      { name: 'market.candles_ltf', drop_after: '7 days' },
      { name: 'market.position_events', drop_after: '30 days' },
      { name: 'market.swap_minutes', drop_after: '35 days' },
      { name: 'market.swaps', drop_after: '30 days' },
    ]);
    const compression = await pool.query<{ name: string; after: string }>(
      `SELECT hypertable_schema || '.' || hypertable_name AS name, config ->> 'compress_after' AS after
       FROM timescaledb_information.jobs WHERE proc_name = 'policy_compression' AND hypertable_name LIKE 'swap%' ORDER BY 1`,
    );
    expect(compression.rows).toEqual([
      { name: 'market.swap_minutes', after: '2 days' },
      { name: 'market.swaps', after: '2 days' },
    ]);
  });

  it(
    'refuses UPDATE and DELETE on append-only tables to every app role',
    async () => {
      const triggers = await pool.query<{ name: string }>(
        `SELECT DISTINCT tgrelid::regclass::text AS name FROM pg_trigger WHERE tgname = 'append_only' ORDER BY 1`,
      );
      expect(triggers.rows.map((r) => r.name)).toEqual(APPEND_ONLY);
      const allowed = await inTransaction(async (c) => {
        await c.query(FIXTURE);
        const passed: string[] = [];
        for (const table of APPEND_ONLY) {
          const [schema, name] = table.split('.');
          const column = await c.query<{ column_name: string }>(
            `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2
           AND is_identity = 'NO' AND is_generated = 'NEVER' ORDER BY ordinal_position LIMIT 1`,
            [schema, name],
          );
          const set = column.rows[0]?.column_name;
          const rows = await c.query(`SELECT 1 FROM ${table}`);
          expect(rows.rowCount, table).toBeGreaterThan(0);
          for (const role of APP_ROLES) {
            // Whether the role lacks the privilege or the trigger refuses, the answer is insufficient_privilege.
            for (const statement of [`UPDATE ${table} SET ${set} = ${set}`, `DELETE FROM ${table}`]) {
              const code = await failsWith(c, role, statement);
              if (code !== '42501') passed.push(`${role}: ${statement} -> ${code}`);
            }
          }
        }
        return passed;
      });
      expect(allowed).toEqual([]);
    },
    SLOW,
  );

  it('shows the api only the rows of its principal', async () => {
    const result = await inTransaction(async (c) => {
      await c.query('SET LOCAL ROLE api');
      for (const [id, byte] of [
        [ALICE, '0a'],
        [BOB, '0b'],
      ] as const) {
        await c.query("SELECT set_config('app.principal_id', $1, true)", [id]);
        await c.query('INSERT INTO users.principals (id) VALUES ($1)', [id]);
        await c.query(
          `INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin)
           VALUES ($1, 'evm', decode(repeat($2, 20), 'hex'), 'embedded', 'created')`,
          [id, byte],
        );
      }
      await c.query("SELECT set_config('app.principal_id', $1, true)", [ALICE]);
      const wallets = await c.query<{ principal_id: string }>('SELECT principal_id FROM wallet.wallets');
      const principals = await c.query<{ id: string }>('SELECT id FROM users.principals');
      const updated = await c.query('UPDATE wallet.wallets SET label = $1 WHERE principal_id = $2', ['x', BOB]);
      const foreign = await failsWith(
        c,
        'api',
        `INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin)
         VALUES ('${BOB}', 'evm', decode(repeat('0c', 20), 'hex'), 'embedded', 'created')`,
      );
      await c.query("SELECT set_config('app.principal_id', '', true)");
      const anonymous = await c.query('SELECT 1 FROM wallet.wallets');
      return { wallets: wallets.rows, principals: principals.rows, updated: updated.rowCount, foreign, anonymous };
    });
    expect(result.wallets).toEqual([{ principal_id: ALICE }]);
    expect(result.principals).toEqual([{ id: ALICE }]);
    expect(result.updated).toBe(0);
    expect(result.foreign).toBe('42501');
    expect(result.anonymous.rowCount).toBe(0);
  });

  it('requires notification rules to belong to the same principal, allowing account-wide notifications', async () => {
    await inTransaction(async (c) => {
      await c.query('INSERT INTO users.principals (id) VALUES ($1), ($2)', [ALICE, BOB]);
      await c.query(
        `INSERT INTO alert.rules (id, principal_id, kind, condition, schema_version)
         VALUES ($1, $1, 'new-login', '{}', 1)`,
        [ALICE],
      );
      await c.query('SET LOCAL ROLE worker');
      const inserted = await c.query<{ principal_id: string; rule_id: string | null }>(
        `INSERT INTO alert.notifications (principal_id, rule_id, kind, title)
         VALUES ($1, $1, 'new-login', 'Rule alert'), ($2, NULL, 'info', 'Account alert')
         RETURNING principal_id, rule_id`,
        [ALICE, BOB],
      );
      expect(inserted.rows).toEqual([
        { principal_id: ALICE, rule_id: ALICE },
        { principal_id: BOB, rule_id: null },
      ]);
      expect(
        await failsWith(
          c,
          'worker',
          `INSERT INTO alert.notifications (principal_id, rule_id, kind, title)
           VALUES ('${BOB}', '${ALICE}', 'new-login', 'Foreign rule')`,
        ),
      ).toBe('23503');
      expect(
        await failsWith(
          c,
          'worker',
          `UPDATE alert.notifications SET principal_id = '${BOB}' WHERE rule_id = '${ALICE}'`,
        ),
      ).toBe('23503');
    });
  });

  it.each(['listed', 'paused', 'delisted'])('limits social stats and days for a %s trader', async (status) => {
    await inTransaction(async (c) => {
      await c.query('INSERT INTO users.principals (id) VALUES ($1), ($2)', [ALICE, BOB]);
      await c.query(
        `INSERT INTO users.consents (id, principal_id, kind, text_version)
         VALUES ($1, $1, 'public_profile', 'v1'), ($2, $2, 'public_profile', 'v1')`,
        [ALICE, BOB],
      );
      await c.query(
        `INSERT INTO social.traders (principal_id, consent_id, status, status_reason)
         VALUES ($1, $1, 'listed', NULL), ($2, $2, $3, $4)`,
        [ALICE, BOB, status, status === 'delisted' ? 'test' : null],
      );
      await c.query(
        `INSERT INTO social.trader_stats (principal_id, period, eligible, as_of)
         VALUES ($1, 'all', true, now()), ($2, 'all', true, now())`,
        [ALICE, BOB],
      );
      await c.query(
        'INSERT INTO social.trader_days (principal_id, day) VALUES ($1, CURRENT_DATE), ($2, CURRENT_DATE)',
        [ALICE, BOB],
      );
      for (const table of ['social.trader_stats', 'social.trader_days']) {
        await c.query('SET LOCAL ROLE worker');
        expect((await c.query(`SELECT 1 FROM ${table}`)).rowCount).toBe(2);
        await c.query('SET LOCAL ROLE api');
        for (const principal of ['', ALICE, BOB]) {
          await c.query("SELECT set_config('app.principal_id', $1, true)", [principal]);
          const visible = await c.query<{ principal_id: string }>(`SELECT principal_id FROM ${table} ORDER BY 1`);
          const expected = status === 'listed' || principal === BOB ? [ALICE, BOB] : [ALICE];
          expect(
            visible.rows.map((row) => row.principal_id),
            `${table}: ${principal || 'anonymous'}`,
          ).toEqual(expected);
        }
      }
    });
  });

  it('tells whether a handle is held across accounts only through the definer function', async () => {
    const result = await inTransaction(async (c) => {
      await c.query(
        "INSERT INTO users.principals (username, username_set_at, referral_code, code_set_at) VALUES ('held_name', now(), 'HeldCode', now())",
      );
      await c.query('SET LOCAL ROLE api');
      await c.query("SELECT set_config('app.principal_id', '', true)");
      const direct = await c.query('SELECT 1 FROM users.principals');
      const ask = async (kind: string, value: string) =>
        (await c.query<{ held: boolean | null }>('SELECT users.handle_taken($1, $2) AS held', [kind, value])).rows[0]
          ?.held;
      return {
        direct: direct.rowCount,
        name: await ask('username', 'HELD_name'),
        code: await ask('code', 'heldcode'),
        free: await ask('username', 'free_name'),
        other: await ask('other', 'held_name'),
      };
    });
    expect(result).toEqual({ direct: 0, name: true, code: true, free: false, other: null });
  });

  it('opens and resumes a session only through the definer functions', async () => {
    const result = await inTransaction(async (c) => {
      await c.query('SET LOCAL ROLE api');
      const opened = await c.query<{ principal_id: string; principal_status: string }>(
        "SELECT * FROM users.open_session('did:privy:test', sha256('token'), 'test device', NULL)",
      );
      const own = await c.query('SELECT 1 FROM users.sessions');
      await c.query("SELECT set_config('app.principal_id', '', true)");
      const hidden = await c.query('SELECT 1 FROM users.sessions');
      const resumed = await c.query<{ principal_id: string }>("SELECT * FROM users.resume_session(sha256('token'))");
      const unknown = await c.query("SELECT * FROM users.resume_session(sha256('other'))");
      return { opened: opened.rows[0], own: own.rowCount, hidden: hidden.rowCount, resumed, unknown };
    });
    expect(result.opened?.principal_status).toBe('active');
    expect(result.own).toBe(1);
    expect(result.hidden).toBe(0);
    expect(result.resumed.rows[0]?.principal_id).toBe(result.opened?.principal_id);
    expect(result.unknown.rowCount).toBe(0);
  });

  it('links a Telegram chat once with a live code, keeps the code of a taken user, and refuses a stale one', async () => {
    const result = await inTransaction(async (c) => {
      await c.query('SET LOCAL ROLE api');
      const one = (
        await c.query<{ principal_id: string }>(
          "SELECT * FROM users.open_session('did:privy:one', sha256('t1'), NULL, NULL)",
        )
      ).rows[0]?.principal_id;
      const two = (
        await c.query<{ principal_id: string }>(
          "SELECT * FROM users.open_session('did:privy:two', sha256('t2'), NULL, NULL)",
        )
      ).rows[0]?.principal_id;
      const code = async (principal: string | undefined, seed: string, ttl: string) => {
        await c.query("SELECT set_config('app.principal_id', $1, true)", [principal]);
        await c.query(
          `INSERT INTO users.telegram_link_codes (principal_id, code_hash, expires_at) VALUES ($1, sha256($2::bytea), now() + $3::interval)
           ON CONFLICT (principal_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at`,
          [principal, seed, ttl],
        );
      };
      const link = async (seed: string, subject: string) =>
        (
          await c.query<{ status: string }>('SELECT status FROM users.link_telegram(sha256($1::bytea), $2, $3)', [
            seed,
            subject,
            Buffer.from('chat'),
          ])
        ).rows[0]?.status;
      await code(one, 'AAAA', '10 minutes');
      const first = await link('AAAA', 'hmac-1');
      const again = await link('AAAA', 'hmac-1');
      await code(two, 'BBBB', '10 minutes');
      const taken = await link('BBBB', 'hmac-1');
      const keptCode = await c.query('SELECT 1 FROM users.telegram_link_codes WHERE principal_id = $1', [two]);
      await code(two, 'CCCC', '-1 minute');
      const stale = await link('CCCC', 'hmac-2');
      await c.query("SELECT set_config('app.principal_id', $1, true)", [one]);
      const live = await c.query("SELECT 1 FROM users.identities WHERE provider = 'telegram' AND unlinked_at IS NULL");
      return { first, again, taken, kept: keptCode.rowCount, stale, live: live.rowCount };
    });
    expect(result).toEqual({ first: 'linked', again: 'invalid', taken: 'taken', kept: 1, stale: 'invalid', live: 1 });
  });

  it.each([['0034_idempotency_purge_identity'], ['0034_handle_taken', '0035_live_consents']])(
    'upgrades the previously shipped history %j without renaming it',
    async (...shipped) => {
      expect((await migrator.migrateTo('0033_sanctions_delist')).error).toBeUndefined();
      const legacy = new Migrator({
        db,
        disableTransactions: true,
        provider: {
          getMigrations: async () =>
            Object.fromEntries(
              Object.entries(migrations)
                .filter(([name]) => name < '0034' || shipped.includes(name))
                .map(([name, migration]) => [
                  name,
                  name === '0035_live_consents'
                    ? migration
                    : {
                        up: (connection: Kysely<unknown>) =>
                          connection.transaction().execute((transaction) => migration.up(transaction)),
                      },
                ]),
            ),
        },
      });
      expect((await legacy.migrateToLatest()).error).toBeUndefined();
      const history = await pool.query('SELECT name, timestamp FROM kysely_migration ORDER BY name');
      const upgraded = await migrator.migrateToLatest();
      expect(upgraded.error).toBeUndefined();
      expect(upgraded.results?.map((result) => result.migrationName)).toEqual(
        Object.keys(migrations).filter((name) => name >= '0034' && !shipped.includes(name)),
      );
      const after = await pool.query('SELECT name, timestamp FROM kysely_migration ORDER BY name');
      expect(after.rows.filter((row) => history.rows.some((old) => old.name === row.name))).toEqual(history.rows);
      expect((await migrator.migrateToLatest()).results).toEqual([]);
    },
    SLOW,
  );

  it('orders every pool by TVL from an index, not a sort', async () => {
    const plan = await inTransaction(async (c) => {
      await c.query('SET LOCAL enable_seqscan = off');
      const { rows } = await c.query<{ 'QUERY PLAN': string }>(
        'EXPLAIN SELECT pool_id FROM market.pool_cards ORDER BY tvl_usd DESC NULLS LAST, pool_id LIMIT 20',
      );
      return rows.map((row) => row['QUERY PLAN']).join('\n');
    });
    expect(plan).toContain('pool_cards_tvl_order_idx');
    expect(plan).not.toContain('Sort');
  });

  it('pages the ERC-20 tokens without decimals from an index, not a sort', async () => {
    const plan = await inTransaction(async (c) => {
      await c.query('SET LOCAL enable_seqscan = off');
      const { rows } = await c.query<{ 'QUERY PLAN': string }>(
        "EXPLAIN SELECT token_id FROM asset.tokens WHERE chain_no = 1 AND standard = 'erc20' AND decimals IS NULL AND token_id > 0 ORDER BY token_id LIMIT 60",
      );
      return rows.map((row) => row['QUERY PLAN']).join('\n');
    });
    expect(plan).toContain('tokens_without_decimals_idx');
    expect(plan).not.toContain('Sort');
  });

  it(
    'queues every priced token without holding back prices, and catches up with those that changed meanwhile',
    async () => {
      const queued = () =>
        pool
          .query('SELECT token_id::int AS id FROM asset.supply_due ORDER BY 1')
          .then((r) => r.rows.map((row) => row.id));
      expect((await migrator.migrateTo('0069_position_histories')).error).toBeUndefined();
      const sessions = new pg.Pool({ connectionString: url, max: 2 });
      const writer = await sessions.connect();
      const reader = await sessions.connect();
      try {
        await pool.query(`
          INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
            VALUES (1, 'eip155:1', 'one', 'evm', 'One', 1, 10, 1000);
          INSERT INTO asset.tokens (token_id, chain_no, vm, standard, address) OVERRIDING SYSTEM VALUE
            SELECT n, 1, 'evm', 'erc20', decode(repeat('0' || n, 20), 'hex') FROM generate_series(1, 4) n;
          INSERT INTO asset.prices (token_id, price_usd, state, observed_at)
            VALUES (1, 1, 'exact', now()), (2, 1, 'exact', now()), (3, 1, 'stale', now())`);
        // These changes are open while the migration copies, and commit after its copy could see them.
        await writer.query('BEGIN');
        await writer.query("UPDATE asset.prices SET state = 'stale' WHERE token_id = 2");
        await writer.query("UPDATE asset.prices SET state = 'exact' WHERE token_id = 3");
        await writer.query(
          "INSERT INTO asset.prices (token_id, price_usd, state, observed_at) VALUES (4, 1, 'exact', now())",
        );
        const up = migrator.migrateToLatest();
        // The migration lets go of everything between two tries, so look only while it waits.
        const held = `SELECT DISTINCT l.mode FROM pg_locks l WHERE l.granted
          AND l.relation IN ('asset.prices'::regclass, 'asset.tokens'::regclass)
          AND pid IN (SELECT pid FROM pg_locks WHERE NOT granted AND relation IS NOT NULL)`;
        await expect
          .poll(async () => (await pool.query(held)).rows, { timeout: 9000, interval: 10 })
          .toEqual([{ mode: 'AccessShareLock' }]);
        await reader.query("SET lock_timeout = '1s'");
        expect((await reader.query('SELECT state FROM asset.prices WHERE token_id = 1')).rows).toEqual([
          { state: 'exact' },
        ]);
        await writer.query('COMMIT');
        expect((await up).error).toBeUndefined();
        expect(await queued()).toEqual([1, 3, 4]);
        expect((await migrator.migrateTo('0069_position_histories')).error).toBeUndefined();
        expect((await migrator.migrateToLatest()).error).toBeUndefined();
        expect(await queued()).toEqual([1, 3, 4]);
      } finally {
        writer.release(true);
        reader.release(true);
        await sessions.end();
      }
    },
    SLOW,
  );

  it.each([
    ['market.pool_due', 'asset.prices'],
    ['asset.prices', 'market.pool_due'],
    ['asset.tokens', 'asset.prices'],
  ])(
    'waits for a writer that locks %s before %s, both up and down',
    async (first, second) => {
      const sessions = new pg.Pool({ connectionString: url, max: 1 });
      const writer = await sessions.connect();
      try {
        expect((await migrator.migrateTo('0069_position_histories')).error).toBeUndefined();
        for (const run of [() => migrator.migrateToLatest(), () => migrator.migrateTo('0069_position_histories')]) {
          await writer.query('BEGIN');
          await writer.query(`LOCK TABLE ${first} IN ROW EXCLUSIVE MODE`);
          const done = run();
          const blocked = 'SELECT 1 FROM pg_locks WHERE NOT granted AND relation = $1::regclass';
          await expect
            .poll(async () => (await pool.query(blocked, [first])).rowCount, { timeout: 9000, interval: 10 })
            .toBe(1);
          await writer.query(`LOCK TABLE ${second} IN ROW EXCLUSIVE MODE`);
          await writer.query('COMMIT');
          expect((await done).error).toBeUndefined();
        }
        expect((await migrator.migrateToLatest()).error).toBeUndefined();
      } finally {
        writer.release(true);
        await sessions.end();
      }
    },
    SLOW,
  );

  it.each(UNDONE_BY_0070)(
    'takes 0070 down beside a transaction that read %s and then reads the other tables',
    async (first) => {
      const sessions = new pg.Pool({ connectionString: url, max: 1 });
      const reader = await sessions.connect();
      try {
        expect((await migrator.migrateToLatest()).error).toBeUndefined();
        await reader.query('BEGIN');
        await reader.query(`SELECT FROM ${first} LIMIT 1`);
        const down = migrator.migrateTo('0069_position_histories');
        const blocked = 'SELECT 1 FROM pg_locks WHERE NOT granted AND relation = $1::regclass';
        await expect
          .poll(async () => (await pool.query(blocked, [first])).rowCount, { timeout: 9000, interval: 10 })
          .toBe(1);
        for (const table of UNDONE_BY_0070) await reader.query(`SELECT FROM ${table} LIMIT 1`);
        await reader.query('COMMIT');
        expect((await down).error).toBeUndefined();
        expect((await migrator.migrateToLatest()).error).toBeUndefined();
      } finally {
        reader.release(true);
        await sessions.end();
      }
    },
    SLOW,
  );

  it(
    'takes 0070 before or after 0071, and both down and up again, to the same schema',
    async () => {
      const facts = async () => {
        const { rows } = await pool.query<{ fact: string }>(
          `
          SELECT format('column %s.%s %s %s %s', attrelid::regclass, attname, format_type(atttypid, atttypmod),
                   attnotnull, attacl) AS fact
            FROM pg_attribute JOIN pg_class c ON c.oid = attrelid
            WHERE relnamespace::regnamespace::text = ANY ($1) AND relkind IN ('r', 'p') AND attnum > 0 AND NOT attisdropped
          UNION ALL SELECT format('default %s %s', adrelid::regclass, pg_get_expr(adbin, adrelid))
            FROM pg_attrdef JOIN pg_class c ON c.oid = adrelid WHERE relnamespace::regnamespace::text = ANY ($1)
          UNION ALL SELECT format('table %s %s', oid::regclass, relacl) FROM pg_class
            WHERE relnamespace::regnamespace::text = ANY ($1) AND relkind IN ('r', 'p')
          UNION ALL SELECT format('constraint %s %s %s', conrelid::regclass, conname, pg_get_constraintdef(oid))
            FROM pg_constraint WHERE connamespace::regnamespace::text = ANY ($1)
          UNION ALL SELECT pg_get_indexdef(i.indexrelid) FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid
            WHERE relnamespace::regnamespace::text = ANY ($1)
          UNION ALL SELECT pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = tgrelid
            WHERE relnamespace::regnamespace::text = ANY ($1) AND NOT tgisinternal
          UNION ALL SELECT format('%s %s', pg_get_functiondef(oid), proacl) FROM pg_proc
            WHERE pronamespace::regnamespace::text = ANY ($1) AND prokind = 'f'
          UNION ALL SELECT format('job %s %s %s', proc_name, hypertable_name, config - 'hypertable_id')
            FROM timescaledb_information.jobs WHERE hypertable_schema = ANY ($1)
          ORDER BY 1`,
          [ours],
        );
        return rows.map((row) => row.fact);
      };
      const undone = async () => {
        expect((await migrator.migrateTo('0069_position_histories')).error).toBeUndefined();
        return facts();
      };
      expect((await migrator.migrateToLatest()).error).toBeUndefined();
      const inOrder = await facts();
      expect(inOrder.some((fact) => fact.startsWith('job policy_compression swap_minutes'))).toBe(true);
      const base = await undone();
      expect((await migrator.migrateToLatest()).error).toBeUndefined();
      expect(await facts()).toEqual(inOrder);
      expect(await undone()).toEqual(base);

      // A database that took 0071 while 0070 was not merged yet.
      const { '0070_swap_minutes': _, ...merged } = migrations;
      const earlier = new Migrator({
        db,
        allowUnorderedMigrations: true,
        provider: { getMigrations: async () => merged },
      });
      expect((await earlier.migrateToLatest()).results?.map((r) => r.migrationName)).toEqual([
        '0071_pool_observation',
        '0072_audit_work',
      ]);
      const late = await migrator.migrateToLatest();
      expect(late.error).toBeUndefined();
      expect(late.results?.map((r) => r.migrationName)).toEqual(['0070_swap_minutes']);
      expect(await facts()).toEqual(inOrder);
      expect(await undone()).toEqual(base);
      expect((await migrator.migrateToLatest()).error).toBeUndefined();
      expect(await facts()).toEqual(inOrder);
    },
    SLOW,
  );

  describe('EVM audit work', () => {
    const chains = `INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
      SELECT n, 'eip155:'||n, 'chain-'||n, 'evm', 'Fixture', 1, 64, 20000 FROM generate_series(301,304) n`;
    const work = `INSERT INTO network.audit_work (chain_no,kind,reason,from_block,to_block,emitter,pool_ref)
      VALUES (301,'excluded','disabled',11,NULL,decode(repeat('01',20),'hex'),decode(repeat('01',20),'hex'))`;

    it('limits access to the indexer and rejects inconsistent evidence', async () => {
      await inTransaction(async (c) => {
        await c.query(chains);
        for (const role of [...APP_ROLES, 'signer']) {
          const read = await failsWith(c, role, 'SELECT * FROM network.audit_work');
          expect(read, role).toBe(role === 'indexer' ? null : '42501');
        }
        await c.query('SET LOCAL ROLE indexer');
        await c.query(work);
        expect(await failsWith(c, 'indexer', work)).toBe('23505');
        expect(await failsWith(c, 'indexer', work.replace('11,NULL', '12,NULL'))).toBe('23505');
        for (const change of [
          'from_block=-1',
          'to_block=10',
          "reason='foreign'",
          "kind='event', reason='receipt', retry_at=now(), to_block=11, block_hash=sha256('b'), log_index=0",
          `kind='destination', reason='moved', retry_at=now(), to_block=11,
           block_hash=sha256('b'), tx_hash=sha256('tx'), topic=sha256('topic')`,
          "pool_ref=decode(repeat('02',20),'hex')",
          'attempts=1',
          'retry_at=now()',
          'log_count=0',
          'log_index=1',
        ]) {
          expect(await failsWith(c, 'indexer', `UPDATE network.audit_work SET ${change}`), change).toBe('23514');
        }
        expect((await c.query('UPDATE network.audit_work SET to_block=21')).rowCount).toBe(1);
        expect((await c.query('DELETE FROM network.audit_work')).rowCount).toBe(1);
      });
    });

    it('keys events by branch and index, and compacts spans independently of retry time', async () => {
      await inTransaction(async (c) => {
        await c.query(chains);
        const events = `INSERT INTO network.audit_work
          (chain_no,kind,reason,from_block,to_block,block_hash,log_index,tx_hash,emitter,pool_ref,topic,retry_at)
          SELECT 301,'event','receipt',12,12,sha256(b::text::bytea),i,sha256('tx'),a,a,sha256('topic'),now()
          FROM generate_series(1,2) b CROSS JOIN generate_series(0,1) i,
          (SELECT decode(repeat('01',20),'hex') a) addr`;
        expect((await c.query(events)).rowCount).toBe(4);
        expect((await c.query(`${events} ON CONFLICT DO NOTHING`)).rowCount).toBe(0);
        const span = `INSERT INTO network.audit_work
          (chain_no,kind,reason,from_block,to_block,emitter,log_count,retry_at)
          VALUES (301,'emitter','unanswered',7,9,decode(repeat('01',20),'hex'),1,now())`;
        await c.query(span);
        await c.query('UPDATE network.audit_work SET attempts=2, retry_at=now()');
        await c.query(`${span.replace('7,9', '3,15')} ON CONFLICT (chain_no,work_id)
          DO UPDATE SET from_block=excluded.from_block,to_block=excluded.to_block`);
        expect((await c.query('SELECT count(*)::int AS n FROM network.audit_work')).rows).toEqual([{ n: 5 }]);
        await c.query(`INSERT INTO network.audit_work
          (chain_no,kind,reason,from_block,to_block,emitter,pool_ref,block_hash,tx_hash,topic,log_count,retry_at)
          SELECT 301,'destination','moved',20,20,a,a,sha256('new'),sha256('tx'),sha256('swap'),2,now()
          FROM (SELECT decode(repeat('01',20),'hex') a) addr`);
        await c.query(`INSERT INTO network.audit_work
          (chain_no,kind,reason,from_block,to_block,emitter,pool_ref,retry_at) VALUES
          (301,'disputed','capacity',3,9,NULL,NULL,now()),
          (301,'excluded','unregistered',10,19,decode(repeat('01',20),'hex'),sha256('pool'),NULL),
          (301,'backfill','registered',10,19,decode(repeat('01',20),'hex'),sha256('pool'),now())`);
        expect((await c.query('SELECT count(DISTINCT kind)::int AS n FROM network.audit_work')).rows).toEqual([
          { n: 6 },
        ]);
      });
    });

    it('keeps distant disputed spans separate and replays each start once', async () => {
      await inTransaction(async (c) => {
        await c.query(chains);
        const insert = `INSERT INTO network.audit_work(chain_no,kind,reason,from_block,to_block,retry_at) VALUES
          (301,'disputed','dense',1000,1000,now()),(301,'disputed','dense',200000,200000,now()),
          (301,'disputed','legacy',10,19,now()),(301,'disputed','legacy',500000,500009,now())`;
        expect((await c.query(insert)).rowCount).toBe(4);
        await c.query(
          "UPDATE network.audit_work SET attempts=1, retry_at=now()+interval '30 seconds' WHERE chain_no=301",
        );
        expect((await c.query(`${insert} ON CONFLICT (chain_no,work_id) DO NOTHING`)).rowCount).toBe(0);
        const rows = await c.query(
          'SELECT work_id FROM network.audit_work WHERE chain_no=301 AND attempts=1 ORDER BY work_id',
        );
        expect(rows.rows.map((row) => row.work_id)).toEqual([
          'disputed:dense:1000',
          'disputed:dense:200000',
          'disputed:legacy:10',
          'disputed:legacy:500000',
        ]);
      });
    });

    it(
      'marks lost intervals unproven atomically on Down, including exclusions',
      async () => {
        const down = () => migrator.migrateTo('0071_pool_observation');
        try {
          await pool.query(chains);
          await pool.query(work);
          await pool.query(`INSERT INTO network.checkpoints(chain_no,dataset,scope,cursor_block) VALUES
          (301,'audit_held','',-1),(301,'audit_frontier','',40),(301,'audit_guard','writer',8),
          (302,'audit_held','',4),(302,'audit_frontier','',8),(303,'audit_frontier','',0),
          (304,'audit_held','',30),(304,'audit_frontier','',20),(304,'audit_guard','other',99)`);
          await inTransaction(async (reader) => {
            await reader.query('SELECT 1 FROM network.chains');
            const started = performance.now();
            expect((await down()).error).toMatchObject({ code: '55P03' });
            expect(performance.now() - started).toBeLessThan(5000);
            const rows = await pool.query(`SELECT dataset,cursor_block FROM network.checkpoints
              WHERE chain_no=301 ORDER BY dataset`);
            expect(rows.rows).toEqual([
              { dataset: 'audit_frontier', cursor_block: '40' },
              { dataset: 'audit_guard', cursor_block: '8' },
              { dataset: 'audit_held', cursor_block: '-1' },
            ]);
            expect((await pool.query('SELECT 1 FROM network.audit_work WHERE chain_no=301')).rowCount).toBe(1);
          });
          await inTransaction(async (c) => {
            await c.query('SELECT * FROM network.audit_work');
            expect((await down()).error).toMatchObject({ code: '55P03' });
            const held = await c.query(
              "SELECT cursor_block FROM network.checkpoints WHERE chain_no=301 AND dataset='audit_held'",
            );
            expect(held.rows).toEqual([{ cursor_block: '-1' }]);
          });
          expect((await down()).error).toBeUndefined();
          expect((await pool.query("SELECT to_regclass('network.audit_work') AS name")).rows).toEqual([{ name: null }]);
          await inTransaction(async (c) => {
            await c.query('UPDATE network.chains SET enabled=true WHERE chain_no=301');
            expect((await migrator.migrateToLatest()).error).toMatchObject({ code: '55P03' });
            expect((await c.query("SELECT to_regclass('network.audit_work') AS name")).rows).toEqual([{ name: null }]);
          });
          const remaining = await pool.query(`SELECT chain_no,dataset,scope,cursor_block FROM network.checkpoints
          WHERE chain_no BETWEEN 301 AND 304 ORDER BY chain_no,dataset`);
          expect(remaining.rows).toEqual([
            { chain_no: 301, dataset: 'audit_held', scope: '', cursor_block: '11' },
            { chain_no: 302, dataset: 'audit_held', scope: '', cursor_block: '4' },
            { chain_no: 303, dataset: 'audit_held', scope: '', cursor_block: '0' },
            { chain_no: 304, dataset: 'audit_guard', scope: 'other', cursor_block: '99' },
            { chain_no: 304, dataset: 'audit_held', scope: '', cursor_block: '20' },
          ]);
          expect((await migrator.migrateToLatest()).error).toBeUndefined();
          expect((await pool.query('SELECT * FROM network.audit_work')).rows).toEqual([]);
          const held = await pool.query(
            "SELECT cursor_block FROM network.checkpoints WHERE chain_no=301 AND dataset='audit_held'",
          );
          expect(held.rows).toEqual([{ cursor_block: '11' }]);
        } finally {
          await migrator.migrateToLatest();
          await pool.query('DELETE FROM network.audit_work WHERE chain_no BETWEEN 301 AND 304');
          await pool.query('DELETE FROM network.checkpoints WHERE chain_no BETWEEN 301 AND 304');
          await pool.query('DELETE FROM network.chains WHERE chain_no BETWEEN 301 AND 304');
        }
      },
      SLOW,
    );
  });

  it(
    'migrates down to empty and up again',
    async () => {
      const down = await migrator.migrateTo(NO_MIGRATIONS);
      expect(down.error).toBeUndefined();
      expect(await schemaCount()).toBe(0);
      const up = await migrator.migrateToLatest();
      expect(up.error).toBeUndefined();
      expect(up.results?.length).toBe(Object.keys(migrations).length);
    },
    SLOW,
  );
});
