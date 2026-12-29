import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createMigrator, writeProviderCandles } from '../../src/index.ts';
import type { DB } from '../../src/schema.ts';
import { MIGRATED, poolTracker } from '../index.ts';

// A third party's bars sit in the higher-timeframe candle table with their volume and trade count missing, written
// by the worker only and never over the pool's own coverage.
const url = inject('databaseUrl');

const POOL = `
INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
  VALUES (1, 'eip155:1', 'chain-one', 'evm', 'Chain One', 1, 1, 1000);
INSERT INTO dex.protocols (slug, name) VALUES ('test', 'Test');
INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
  VALUES (1, 'test', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source) VALUES (1, 'evm', 1, 'first', 'test');
INSERT INTO asset.tokens (chain_no, vm, standard, address)
  VALUES (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex')), (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'));
INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
  VALUES (1, 1, 2, 2, 'address_order', 'high', 1);
INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
  token1_id, fee_kind, fee_ppb, tick_spacing)
  VALUES (1, 1, 'tick', 'contract', 1, decode(repeat('11', 20), 'hex'), 1, 1, 2, 'fixed', 3000000, 60);`;

describe('provider candles', () => {
  const pools = poolTracker();
  const database = `provider_candles_${randomUUID().replaceAll('-', '')}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let db: Kysely<unknown>;

  const code = async (statement: string): Promise<string | null> => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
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
    db = new Kysely({ dialect: new PostgresDialect({ pool: pools.open({ connectionString: testUrl.href, max: 1 }) }) });
    expect((await createMigrator(db).migrateToLatest()).error).toBeUndefined();
    await pool.query(POOL);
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

  const day = (n: number) => new Date(Date.UTC(2026, 0, n));
  const bar = (bucket: Date, close = '2') => ({ bucket, open: '1', high: '9', low: '1', close });
  const stored = async () =>
    (
      await pool.query("SELECT bucket, close::text FROM market.candles_htf WHERE basis = 'provider' ORDER BY bucket")
    ).rows.map((r) => [(r.bucket as Date).getUTCDate(), r.close]);
  const coverage = async (basis: string) =>
    (
      await pool.query(
        `SELECT resolution, starts_at, ends_at FROM market.candle_coverage WHERE basis = $1 ORDER BY resolution, starts_at`,
        [basis],
      )
    ).rows.map((r) => [r.resolution, (r.starts_at as Date).getUTCDate(), (r.ends_at as Date).getUTCDate()]);

  it('stores bars, replaces a range on a second write and joins the coverage it touches', async () => {
    const write = (from: number, to: number, bars: ReturnType<typeof bar>[]) =>
      writeProviderCandles(db as Kysely<DB>, { poolId: '1', resolution: '1d', from: day(from), to: day(to), bars });
    await write(1, 4, [bar(day(1)), bar(day(2)), bar(day(3))]);
    await write(1, 4, [bar(day(1), '3'), bar(day(3))]);
    expect(await stored()).toEqual([
      [1, '3'],
      [3, '2'],
    ]);
    await write(4, 6, [bar(day(4))]);
    expect(await coverage('provider')).toEqual([['1d', 1, 6]]);
    await write(1, 4, [bar(day(1), '3'), bar(day(3))]);
    expect(await coverage('provider')).toEqual([['1d', 1, 6]]);
  });

  it('refuses a range outside itself, an empty one and one over the pool’s own coverage', async () => {
    const write = (from: number, to: number, bars: ReturnType<typeof bar>[]) =>
      writeProviderCandles(db as Kysely<DB>, { poolId: '1', resolution: '1d', from: day(from), to: day(to), bars });
    await expect(write(1, 1, [])).rejects.toThrow(RangeError);
    await expect(write(1, 2, [bar(day(2))])).rejects.toThrow(RangeError);
    await pool.query(
      `INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis, source)
       VALUES (1, '1d', $1, $2, 'swap', 'indexer')`,
      [day(10), day(12)],
    );
    await expect(write(9, 11, [bar(day(9))])).rejects.toThrow('own coverage');
    await expect(write(8, 10, [bar(day(8))])).resolves.toBeUndefined();
  });

  it('stores a provider bar without volume or trades, and refuses that on any other row', async () => {
    const insert = (basis: string, volume: string, trades: string) =>
      `INSERT INTO market.candles_htf (pool_id, resolution, bucket, basis, coverage, open, high, low, close, volume0,
         volume1, usd_coverage, trades)
       VALUES (1, '1d', '2026-02-01', '${basis}', 'partial', 1, 1, 1, 1, ${volume}, ${volume}, 'none', ${trades})`;
    expect(await code(insert('provider', 'NULL', 'NULL'))).toBeNull();
    expect(await code(insert('swap', 'NULL', '1'))).toBe('23514');
    expect(await code(insert('swap', '1', 'NULL'))).toBe('23514');
    expect(await code(insert('swap', '1', '1'))).toBeNull();
  });

  it('stores a written bar with its figures missing, not zero', async () => {
    const { rows } = await pool.query(
      `SELECT volume0, volume1, trades, volume_usd, usd_coverage, coverage FROM market.candles_htf
       WHERE basis = 'provider' LIMIT 1`,
    );
    expect(rows[0]).toEqual({
      volume0: null,
      volume1: null,
      trades: null,
      volume_usd: null,
      usd_coverage: 'none',
      coverage: 'partial',
    });
  });

  it('is written by the worker and the indexer only, and read by the api', async () => {
    const as = async (role: string, statement: string) => {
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
    const insert = `INSERT INTO market.candles_htf (pool_id, resolution, bucket, basis, coverage, open, high, low, close,
      usd_coverage) VALUES (1, '1h', '2026-03-01', 'provider', 'partial', 1, 1, 1, 1, 'none')`;
    expect(await as('worker', insert)).toBeNull();
    for (const role of ['api', 'console', 'readonly']) {
      expect(await as(role, insert), role).toBe('42501');
    }
    expect(await as('api', 'SELECT 1 FROM market.candles_htf')).toBeNull();
  });
  it('rolls provider bars and their coverage back together, then migrates up again', async () => {
    await pool.query(`INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis, source)
      VALUES (1, '1h', '2026-04-01', '2026-04-02', 'provider', 'provider'),
             (1, '1m', '2026-04-01', '2026-04-02', 'provider', 'provider')`);
    const { rows: triggers } = await pool.query(`SELECT tgname FROM pg_trigger
      WHERE tgrelid = 'market.candle_coverage'::regclass AND NOT tgisinternal`);
    expect(triggers).toEqual([]);
    expect((await createMigrator(db).migrateTo('0037_audit_append')).error).toBeUndefined();
    expect(await stored()).toEqual([]);
    expect(await coverage('provider')).toEqual([['1m', 1, 2]]);
    expect(await coverage('swap')).toEqual([['1d', 10, 12]]);
    const { rows: security } = await pool.query(`SELECT relforcerowsecurity FROM pg_class
      WHERE oid = 'market.candle_coverage'::regclass`);
    expect(security[0].relforcerowsecurity).toBe(true);
    expect((await createMigrator(db).migrateToLatest()).error).toBeUndefined();
  });
});
