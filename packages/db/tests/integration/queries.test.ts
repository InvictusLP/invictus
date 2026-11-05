import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  createMigrator,
  type DB,
  insertCheck,
  insertOutbox,
  markProcessed,
  quarantineEvents,
  readPoolTargets,
  rewindPoolDepths,
  upsertPoolDepths,
  upsertPoolStates,
  upsertPrices,
} from '../../src/index.ts';

const url = inject('databaseUrl');

describe('queries', () => {
  const database = `queries_${randomUUID().replaceAll('-', '')}`;
  let admin: pg.Pool;
  let owner: Kysely<DB>;
  const pools: pg.Pool[] = [];

  /** A connection set to an application role for every statement, as the real process connects. */
  const as = (role: 'indexer' | 'worker'): Kysely<DB> => {
    const testUrl = new URL(url);
    testUrl.pathname = `/${database}`;
    const pool = new pg.Pool({ connectionString: testUrl.href, max: 2 });
    pool.on('connect', (c) => void c.query(`SET ROLE ${role}`));
    pools.push(pool);
    return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  };
  let indexer: Kysely<DB>;
  let worker: Kysely<DB>;

  const count = async (table: string) =>
    Number((await sql<{ n: string }>`SELECT count(*) AS n FROM ${sql.table(table)}`.execute(owner)).rows[0]?.n);
  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: url });
    await admin.query(`CREATE DATABASE ${database}`);
    await admin.query(`GRANT CONNECT, CREATE ON DATABASE ${database} TO migrator`);
    const testUrl = new URL(url);
    testUrl.pathname = `/${database}`;
    const pool = new pg.Pool({ connectionString: testUrl.href, max: 2 });
    pools.push(pool);
    owner = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
    expect((await createMigrator(owner as unknown as Kysely<unknown>).migrateToLatest()).error).toBeUndefined();
    await sql`
      INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
        VALUES (1, 'eip155:1', 'chain-one', 'evm', 'Chain One', 1, 1, 1000);
      INSERT INTO dex.protocols (slug, name) VALUES ('test', 'Test');
      INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
        VALUES (1, 'test', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
      INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source)
        VALUES (1, 'evm', 1, 'first', 'test');
      INSERT INTO asset.tokens (chain_no, vm, standard, address)
        VALUES (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex')), (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'));
      INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
        VALUES (1, 1, 2, 2, 'address_order', 'high', 1);
      INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id,
        token0_id, token1_id, fee_kind, fee_ppb, tick_spacing)
        SELECT 1, 1, 'tick', 'contract', 1, decode(repeat(lpad(n::text, 2, '0'), 20), 'hex'), 1, 1, 2, 'fixed',
          3000000, 60 FROM generate_series(1, 4) AS n`.execute(owner);
    indexer = as('indexer');
    worker = as('worker');
  }, 60_000);

  afterAll(async () => {
    await Promise.all(pools.map((p) => p.end()));
    if (admin) {
      try {
        await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      } finally {
        await admin.end();
      }
    }
  });

  it('has schema.ts types that match the catalog', async () => {
    const source = readFileSync(new URL('../../src/schema.ts', import.meta.url), 'utf8');
    const interfaces = new Map<string, string>(
      [...source.matchAll(/export interface (\w+) \{([^}]*)\}/g)].map((m) => [m[1] as string, m[2] as string]),
    );
    const tables = [...(interfaces.get('DB') as string).matchAll(/'(\w+\.\w+)': (\w+);/g)];
    expect(tables.length).toBeGreaterThan(0);
    for (const [, table, name] of tables) {
      const declared = new Map(
        [...(interfaces.get(name as string) as string).matchAll(/^\s+(\w+): ([^;]+);/gm)].map((m) => [
          m[1] as string,
          { nullable: (m[2] as string).includes('| null'), generated: (m[2] as string).includes('Generated') },
        ]),
      );
      const [schema, relation] = (table as string).split('.');
      const { rows } = await sql<{ column_name: string; nullable: boolean; generated: boolean }>`
        SELECT column_name, is_nullable = 'YES' AS nullable,
          (column_default IS NOT NULL OR is_identity = 'YES') AS generated
        FROM information_schema.columns WHERE table_schema = ${schema} AND table_name = ${relation}`.execute(owner);
      expect(Object.fromEntries(declared), table).toEqual(
        Object.fromEntries(rows.map((r) => [r.column_name, { nullable: r.nullable, generated: r.generated }])),
      );
    }
  });

  it('moves a pool state only forward', async () => {
    const state = (revision: number, block: number) =>
      ({ pool_id: 1, block_number: String(block), block_time: new Date(0), revision }) as never;
    await upsertPoolStates(indexer, [state(5, 50)]);
    await upsertPoolStates(indexer, [state(3, 30)]);
    const { rows } = await sql<{
      block_number: string;
    }>`SELECT block_number FROM market.pool_state WHERE pool_id = 1`.execute(owner);
    expect(rows[0]?.block_number).toBe('50');
  });

  it('rewinds the active position with the matching distribution, including null', async () => {
    await upsertPoolDepths(indexer, [
      {
        pool_id: '1',
        grid: 'ticks',
        active_id: 10,
        block_number: '10',
        points: [{ tick: 10, net: '1' }],
        reason: null,
      },
    ]);
    for (const activeId of [5, null]) {
      const points = [{ tick: 5, net: '1' }];
      await rewindPoolDepths(indexer, [
        { pool_id: '1', active_id: activeId, block_number: '5', points, state: 'exact', reason: null, revision: '5' },
      ]);
      const row = await owner
        .selectFrom('market.pool_depth')
        .selectAll()
        .where('pool_id', '=', '1')
        .executeTakeFirstOrThrow();
      expect(row).toMatchObject({
        active_id: activeId,
        block_number: '5',
        points,
        state: 'exact',
        reason: null,
        revision: '5',
      });
    }
  });

  it('resolves the read targets of pools for the worker, in one query', async () => {
    expect(await readPoolTargets(worker, [])).toEqual([]);
    const targets = await readPoolTargets(worker, ['2', '3', '99']);
    expect(targets.map((t) => t.pool_id).sort()).toEqual(['2', '3']);
    expect(targets.find((t) => t.pool_id === '2')).toEqual({
      pool_id: '2',
      deployment_id: 1,
      caip2: 'eip155:1',
      protocol: 'test',
      variant: 'test',
      pool_ref: '02'.repeat(20),
      token0: '11'.repeat(20),
      token1: '22'.repeat(20),
    });
  });

  it('records a verification pass as one summary row and a row per mismatch', async () => {
    const pass = { deployment_id: 1, name: 'pool_state', at_block: '77', checked: 3 };
    await insertCheck(worker, pass, [
      { subject: '2', field: 'tick', stored: '5', onchain: '6' },
      { subject: '3', field: 'liquidity', stored: null, onchain: '9' },
    ]);
    await insertCheck(worker, pass, []);
    const checks = await sql<{ mismatches: number; n: string }>`
      SELECT c.mismatches, count(m.id) AS n FROM system.checks c LEFT JOIN system.check_mismatches m ON m.check_id = c.id
      GROUP BY c.id ORDER BY c.id`.execute(owner);
    expect(checks.rows).toEqual([
      { mismatches: 2, n: '2' },
      { mismatches: 0, n: '0' },
    ]);
  });

  it('keeps the newer price whichever role writes last', async () => {
    const price = (usd: string, at: string) =>
      ({ token_id: 1, price_usd: usd, state: 'exact', observed_at: new Date(at) }) as never;
    await upsertPrices(indexer, [price('2', '2026-01-02T00:00:00Z')]);
    await upsertPrices(worker, [price('1', '2026-01-01T00:00:00Z')]);
    const { rows } = await sql<{ price_usd: string }>`SELECT price_usd FROM asset.prices WHERE token_id = 1`.execute(
      owner,
    );
    expect(rows[0]?.price_usd).toBe('2');
  });

  it('writes the outbox, the quarantine and processed events under the roles that own them', async () => {
    await insertOutbox(indexer, [{ topic: 't', key: 'k', payload: { a: 1 } }]);
    const trace = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
    await insertOutbox(indexer, [{ topic: 't', key: 'traced', payload: { a: 1 }, trace }]);
    const stored = await owner.selectFrom('system.outbox').select(['key', 'trace']).orderBy('id').execute();
    expect(stored).toEqual([
      { key: 'k', trace: null },
      { key: 'traced', trace },
    ]);
    for (const bad of [
      'not-a-traceparent',
      '00-00000000000000000000000000000000-b7ad6b7169203331-01',
      '00-0af7651916cd43dd8448eb211c80319c-0000000000000000-01',
    ]) {
      await expect(
        insertOutbox(indexer, [{ topic: 't', key: 'bad', payload: { a: 1 }, trace: bad }]),
      ).rejects.toThrow();
    }
    await quarantineEvents(indexer, [
      { chain_no: 1, key: 'bad', reason: 'undecodable', raw: { x: 1 }, receipt_confirmed: false },
    ]);
    await quarantineEvents(indexer, [
      { chain_no: 1, key: 'bad', reason: 'undecodable', raw: { x: 1 }, receipt_confirmed: false },
    ]);
    expect(await count('network.quarantine')).toBe(1);
    expect(await markProcessed(worker, 'consumer', 1n)).toBe(true);
    expect(await markProcessed(worker, 'consumer', 1n)).toBe(false);
  });
});
