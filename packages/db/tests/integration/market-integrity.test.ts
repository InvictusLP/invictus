import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect } from 'kysely';
import { NO_MIGRATIONS } from 'kysely/migration';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createMigrator } from '../../src/index.ts';
import { migrations } from '../../src/migrations/index.ts';
import { poolTracker } from '../index.ts';

const url = inject('databaseUrl');

describe('market integrity', () => {
  const pools = poolTracker();
  const database = `market_integrity_${randomUUID().replaceAll('-', '')}`;
  let admin: pg.Client;
  let db: Kysely<unknown> | undefined;
  let client: pg.PoolClient | undefined;
  let created = false;

  beforeAll(async () => {
    // Use an isolated database so migration round trips never remove the caller's data.
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${database}"`);
    created = true;
    await admin.query(`GRANT CONNECT, CREATE ON DATABASE "${database}" TO migrator`);
    const testUrl = new URL(url);
    testUrl.pathname = `/${database}`;
    const pool = pools.open({ connectionString: testUrl.toString(), max: 1 });
    db = new Kysely<unknown>({ dialect: new PostgresDialect({ pool }) });
    const migrator = createMigrator(db);
    for (const target of [undefined, NO_MIGRATIONS, undefined]) {
      const result = target ? await migrator.migrateTo(target) : await migrator.migrateToLatest();
      if (result.error) throw result.error;
      expect(result.results).toHaveLength(Object.keys(migrations).length);
      expect(result.results?.every((r) => r.status === 'Success')).toBe(true);
    }
    client = await pool.connect();
    await client.query(`
      BEGIN;
      INSERT INTO network.chains
        (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
      VALUES (1, 'eip155:1', 'chain-one', 'evm', 'Chain One', 1, 1, 1000),
             (2, 'eip155:2', 'chain-two', 'evm', 'Chain Two', 1, 1, 1000);
      INSERT INTO dex.protocols (slug, name) VALUES ('test', 'Test');
      INSERT INTO dex.variants
        (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
      VALUES (1, 'test', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
      INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source)
      VALUES (1, 'evm', 1, 'first', 'test'), (2, 'evm', 1, 'second', 'test'),
             (1, 'evm', 1, 'third', 'test');
      INSERT INTO dex.hooks (deployment_id, address, permissions, returns_delta)
      VALUES (1, decode(repeat('11', 20), 'hex'), 0, false),
             (3, decode(repeat('22', 20), 'hex'), 0, false),
             (2, decode(repeat('33', 20), 'hex'), 0, false);
      INSERT INTO asset.tokens (chain_no, vm, standard, address)
      VALUES (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex')),
             (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'));
      INSERT INTO market.pairs
        (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
      VALUES (1, 1, 2, 2, 'address_order', 'high', 1);
      INSERT INTO market.pools
        (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id,
         token0_id, token1_id, fee_kind, fee_ppb, tick_spacing)
      VALUES (1, 1, 'tick', 'contract', 1, decode(repeat('11', 20), 'hex'), 1, 1, 2, 'fixed', 3000000, 60),
             (1, 1, 'tick', 'contract', 1, decode(repeat('22', 20), 'hex'), 1, 1, 2, 'fixed', 3000000, 60);
      INSERT INTO market.incentives (pool_id, kind, incentive_ref, takes_fees)
      VALUES (1, 'gauge', decode('01', 'hex'), false), (2, 'gauge', decode('02', 'hex'), false);
      INSERT INTO market.positions
        (chain_no, variant_id, position_model, pool_id, position_ref, owner, status, block_number)
      VALUES (1, 1, 'nft', 1, decode('01', 'hex'), decode(repeat('11', 20), 'hex'), 'open', 1);
    `);
  }, 30_000);

  beforeEach(async () => {
    await client?.query('SAVEPOINT test');
  });
  afterEach(async () => {
    await client?.query('ROLLBACK TO SAVEPOINT test');
  });
  afterAll(async () => {
    try {
      if (client) {
        await client.query('ROLLBACK');
        client.release();
      }
      await pools.close();
      if (created) await admin.query(`DROP DATABASE "${database}"`);
    } finally {
      await admin?.end();
    }
  });

  describe('pair membership', () => {
    let pair: string;
    beforeEach(async () => {
      await client?.query(`
        INSERT INTO asset.tokens (token_id, chain_no, vm, standard, address) OVERRIDING SYSTEM VALUE
        VALUES (3, 1, 'evm', 'erc20', decode(repeat('33', 20), 'hex')),
               (4, 1, 'evm', 'erc20', decode(repeat('44', 20), 'hex'));
      `);
      const result = await client?.query<{ pair_id: string }>(`
        INSERT INTO market.pairs
          (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
        VALUES (1, 1, 3, 1, 'address_order', 'high', 1) RETURNING pair_id;
      `);
      pair = result?.rows[0]?.pair_id as string;
    });

    for (const referenced of [false, true]) {
      it.each([
        [2, 3, 3], // Change token_a_id only, with a valid quote.
        [1, 4, 1], // Change token_b_id only.
        [2, 4, 4], // Change both members.
      ])(`updates pair members to (%i, %i), quote %i (referenced=${referenced})`, async (a, b, quote) => {
        if (referenced) {
          await client?.query(
            `INSERT INTO market.pools
              (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id,
               token0_id, token1_id, fee_kind, fee_ppb, tick_spacing)
             VALUES (1, 1, 'tick', 'contract', 1, decode(repeat('33', 20), 'hex'), $1,
                     1, 3, 'fixed', 3000000, 60)`,
            [pair],
          );
        }
        const update = client?.query(
          'UPDATE market.pairs SET token_a_id = $1, token_b_id = $2, quote_token_id = $3 WHERE pair_id = $4',
          [a, b, quote, pair],
        );
        if (referenced) {
          await expect(update).rejects.toMatchObject({
            code: '23514',
            message: 'cannot change members of a pair referenced by a pool',
          });
        } else {
          await expect(update).resolves.toMatchObject({ rowCount: 1 });
        }
      });
    }
  });

  it('accepts unchanged members and metadata updates for a referenced pair', async () => {
    await expect(
      client?.query(`UPDATE market.pairs SET token_a_id = token_a_id, token_b_id = token_b_id,
        confidence = 'medium' WHERE pair_id = 1`),
    ).resolves.toMatchObject({ rowCount: 1 });
  });

  it.each([null, 1])('accepts pool hook %s from its deployment or no hook', async (hook) => {
    await expect(
      client?.query('UPDATE market.pools SET hook_id = $1 WHERE pool_id = 1', [hook]),
    ).resolves.toMatchObject({
      rowCount: 1,
    });
  });
  it.each([2, 3])('rejects pool hook %s from another deployment', async (hook) => {
    await expect(client?.query('UPDATE market.pools SET hook_id = $1 WHERE pool_id = 1', [hook])).rejects.toMatchObject(
      {
        code: '23503',
      },
    );
  });
  it('rejects moving a referenced hook to another deployment', async () => {
    await client?.query('UPDATE market.pools SET hook_id = 1 WHERE pool_id = 1');
    await expect(client?.query('UPDATE dex.hooks SET deployment_id = 3 WHERE hook_id = 1')).rejects.toMatchObject({
      code: '23503',
    });
  });

  const insertCoverage = (resolution: string) =>
    client?.query(
      `INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis, source)
       VALUES (1, $1, now(), now() + interval '1 hour', 'swap', 'indexer')`,
      [resolution],
    );
  it.each(['1m', '5m', '15m', '30m', '1h', '1d'])('accepts candle coverage resolution %s', async (resolution) => {
    await expect(insertCoverage(resolution)).resolves.toMatchObject({ rowCount: 1 });
  });
  it.each(['1s', '4h', '1w', 'invalid', ''])('rejects candle coverage resolution %s', async (resolution) => {
    await expect(insertCoverage(resolution)).rejects.toMatchObject({ code: '23514' });
  });

  const coverage = (role: string, source: string, from: string, to: string, basis = 'swap') =>
    client?.query(
      `SET LOCAL ROLE ${role};
       INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis, source)
       VALUES (1, '1m', '${from}', '${to}', '${basis}', '${source}')`,
    );
  it('lets the indexer write only its own coverage and the worker only history and provider coverage', async () => {
    await expect(coverage('indexer', 'indexer', '2026-01-01', '2026-01-02')).resolves.toBeDefined();
    await client?.query('RESET ROLE');
    await expect(coverage('indexer', 'history', '2026-02-01', '2026-02-02')).rejects.toMatchObject({ code: '42501' });
  });
  it('refuses the worker coverage of the indexer', async () => {
    await expect(coverage('worker', 'indexer', '2026-01-01', '2026-01-02')).rejects.toMatchObject({ code: '42501' });
  });
  it('lets the worker write history coverage', async () => {
    await expect(coverage('worker', 'history', '2026-01-01', '2026-01-02')).resolves.toBeDefined();
  });
  it('refuses overlapping coverage of one basis, from any writer, and accepts touching or another basis', async () => {
    await client?.query(`INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis, source)
      VALUES (1, '1m', '2026-01-02', '2026-01-03', 'swap', 'indexer')`);
    await client?.query('SAVEPOINT overlap');
    await expect(coverage('worker', 'history', '2026-01-02 12:00', '2026-01-04')).rejects.toMatchObject({
      code: '23P01',
    });
    await client?.query('ROLLBACK TO SAVEPOINT overlap');
    await expect(coverage('worker', 'history', '2026-01-01', '2026-01-02')).resolves.toBeDefined();
    await client?.query('RESET ROLE');
    await expect(coverage('worker', 'provider', '2026-01-02', '2026-01-03', 'provider')).resolves.toBeDefined();
  });
  it('ties the provider basis to the provider source', async () => {
    await expect(
      client?.query(`INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis, source)
        VALUES (1, '1m', '2026-01-01', '2026-01-02', 'swap', 'provider')`),
    ).rejects.toMatchObject({ code: '23514' });
  });

  const insertPosition = (lower: number | null, upper: number | null, incentive: number | null = null) =>
    client?.query(
      `INSERT INTO market.positions
        (chain_no, variant_id, position_model, pool_id, position_ref, owner, custody, incentive_id,
         range_lower, range_upper, status, block_number)
       VALUES (1, 1, 'nft', 1, decode('02', 'hex'), decode(repeat('11', 20), 'hex'),
               $1, $2, $3, $4, 'open', 1)`,
      [incentive === null ? 'wallet' : 'incentive', incentive, lower, upper],
    );

  it('accepts an incentive from the position pool', async () => {
    await expect(insertPosition(null, null, 1)).resolves.toMatchObject({ rowCount: 1 });
  });
  it('rejects an incentive from another pool', async () => {
    await expect(insertPosition(null, null, 2)).rejects.toMatchObject({ code: '23503' });
  });
  it('rejects moving a referenced incentive to another pool', async () => {
    await insertPosition(null, null, 1);
    await expect(
      client?.query('UPDATE market.incentives SET pool_id = 2 WHERE incentive_id = 1'),
    ).rejects.toMatchObject({
      code: '23503',
    });
  });

  for (const table of ['positions', 'position_ranges']) {
    describe(table, () => {
      const insertRange = (lower: number | null, upper: number | null) =>
        table === 'positions'
          ? insertPosition(lower, upper)
          : client?.query(
              `INSERT INTO market.position_ranges
                (position_id, from_block, range_lower, range_upper, cause, occurred_at)
               VALUES (1, 1, $1, $2, 'open', now())`,
              [lower, upper],
            );
      it.each([
        [null, null],
        [-10, 10],
      ])('accepts range (%s, %s)', async (lower, upper) => {
        await expect(insertRange(lower, upper)).resolves.toMatchObject({ rowCount: 1 });
      });
      it.each([
        [null, 10],
        [-10, null],
        [10, 10],
        [10, -10],
      ])('rejects range (%s, %s)', async (lower, upper) => {
        await expect(insertRange(lower, upper)).rejects.toMatchObject({ code: '23514' });
      });
    });
  }

  const insertSwap = (chain: number) =>
    client?.query(
      `INSERT INTO market.swaps
        (chain_no, block_time, block_hash, tx_hash, event_ordinal, block_number, tx_index,
         event_index, pool_id, amount0, amount1, decoder_rev)
       VALUES ($1, now(), decode(repeat('11', 32), 'hex'), decode(repeat('22', 32), 'hex'),
               0, 1, 0, 0, 1, 1, -1, 1)`,
      [chain],
    );
  it('accepts a swap on its pool chain', async () => {
    await expect(insertSwap(1)).resolves.toMatchObject({ rowCount: 1 });
  });
  it('rejects a swap on another chain', async () => {
    await expect(insertSwap(2)).rejects.toMatchObject({ code: '23503' });
  });

  const insertEvent = (chain: number, pool: number | null, deployment: number) =>
    client?.query(
      `INSERT INTO market.position_events
        (chain_no, block_time, block_hash, tx_hash, event_ordinal, block_number, tx_index,
         event_index, pool_id, deployment_id, position_ref, kind, decoder_rev)
       VALUES ($1, now(), decode(repeat('11', 32), 'hex'), decode(repeat('22', 32), 'hex'),
               0, 1, 0, 0, $2, $3, decode('01', 'hex'), 'transfer', 1)`,
      [chain, pool, deployment],
    );
  it.each([
    [1, 1, 1],
    [1, null, 1],
    [2, null, 2],
  ])('accepts event chain %s, pool %s, deployment %s', async (chain, pool, deployment) => {
    await expect(insertEvent(chain, pool, deployment)).resolves.toMatchObject({ rowCount: 1 });
  });
  it.each([
    [2, 1, 2], // Deployment agrees with the event chain, but the pool does not.
    [1, 1, 3], // Another deployment on the same chain.
    [2, null, 1], // An unknown pool still requires a deployment on the event chain.
  ])('rejects event chain %s, pool %s, deployment %s', async (chain, pool, deployment) => {
    await expect(insertEvent(chain, pool, deployment)).rejects.toMatchObject({ code: '23503' });
  });
});
