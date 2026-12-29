import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  createMigrator,
  type DB,
  deletePoolsAbove,
  insertCheck,
  insertOutbox,
  markProcessed,
  quarantineEvents,
  readPoolRiskTargets,
  readPoolTargets,
  readRiskTargets,
  rewindPoolDepths,
  upsertFiatRates,
  upsertPoolDepths,
  upsertPoolRisks,
  upsertPoolStates,
  upsertPrices,
  upsertRisks,
} from '../../src/index.ts';
import { MIGRATED, poolTracker } from '../index.ts';

const url = inject('databaseUrl');

describe('queries', () => {
  const database = `queries_${randomUUID().replaceAll('-', '')}`;
  let admin: pg.Pool;
  let owner: Kysely<DB>;
  const pools = poolTracker();

  /** A connection set to an application role for every statement, as the real process connects. */
  const as = (role: 'indexer' | 'worker'): Kysely<DB> => {
    const testUrl = new URL(url);
    testUrl.pathname = `/${database}`;
    const pool = pools.open({ connectionString: testUrl.href, max: 2 });
    pool.on('connect', (c) => void c.query(`SET ROLE ${role}`));
    return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  };
  let indexer: Kysely<DB>;
  let worker: Kysely<DB>;

  const count = async (table: string) =>
    Number((await sql<{ n: string }>`SELECT count(*) AS n FROM ${sql.table(table)}`.execute(owner)).rows[0]?.n);
  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: url });
    await admin.query(`CREATE DATABASE ${database} TEMPLATE ${MIGRATED}`);
    await admin.query(`GRANT CONNECT, CREATE ON DATABASE ${database} TO migrator`);
    const testUrl = new URL(url);
    testUrl.pathname = `/${database}`;
    const pool = pools.open({ connectionString: testUrl.href, max: 2 });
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
    await pools.close();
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

  it('rolls back a pool created past the fork with the rows the worker derived from it, and only that pool', async () => {
    // Two pools of their own: one created before the fork point (block 10) and one after it (block 100).
    const { rows } = await sql<{ pool_id: string }>`
      INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
        token1_id, fee_kind, fee_ppb, tick_spacing, created_block)
      SELECT 1, 1, 'tick', 'contract', 1, decode(repeat(ref, 20), 'hex'), 1, 1, 2, 'fixed', 3000000, 60, block
      FROM (VALUES ('a1', 10), ('b2', 100)) AS v(ref, block)
      RETURNING pool_id::text AS pool_id`.execute(owner);
    const [kept, rolledBack] = rows.map((row) => row.pool_id) as [string, string];
    const ids = sql`SELECT pool_id FROM market.pools WHERE pool_id IN (${kept}, ${rolledBack})`;
    await sql`
      INSERT INTO market.pool_cards (pool_id, chain_no, protocol_id, variant_id, base_token_id, quote_token_id,
          has_hook, liquidity, as_of)
        SELECT pool_id, 1, 1, 1, 1, 2, false, 'active', now() FROM (${ids}) AS p`.execute(owner);
    await sql`INSERT INTO market.pool_risks (pool_id, source, checked_at) SELECT pool_id, 'test', now() FROM (${ids}) AS p`.execute(
      owner,
    );
    await sql`
      INSERT INTO market.pool_windows (pool_id, timeframe, chain_no, block_number, as_of)
        SELECT pool_id, '1h', 1, 1, now() FROM (${ids}) AS p`.execute(owner);
    await sql`INSERT INTO market.pool_days (pool_id, day) SELECT pool_id, '2027-01-01' FROM (${ids}) AS p`.execute(
      owner,
    );
    await deletePoolsAbove(indexer, 1, 50n);
    const left = async (table: string) =>
      (
        await sql<{ pool_id: string }>`
          SELECT pool_id::text AS pool_id FROM ${sql.table(table)} WHERE pool_id IN (${kept}, ${rolledBack})`.execute(
          owner,
        )
      ).rows.map((row) => row.pool_id);
    for (const table of [
      'market.pools',
      'market.pool_cards',
      'market.pool_risks',
      'market.pool_windows',
      'market.pool_days',
    ])
      expect(await left(table), table).toEqual([kept]);
    // The pool kept is removed with its rows, so the tests after this one see the pools they expect.
    for (const table of [
      'market.pool_days',
      'market.pool_cards',
      'market.pool_risks',
      'market.pool_windows',
      'market.pools',
    ])
      await sql`DELETE FROM ${sql.table(table)} WHERE pool_id = ${kept}`.execute(owner);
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

  it('lists the pools without a lock reading first, then the stalest, and keeps the newer check', async () => {
    const ask = (olderThan: string, limit = 10, caip2 = ['eip155:1']) =>
      readPoolRiskTargets(worker, { source: 'geckoterminal', caip2, olderThan: new Date(olderThan), limit });
    expect((await ask('2026-01-10T00:00:00Z')).map((t) => t.pool_id)).toEqual(['1', '2', '3', '4']);
    expect(await ask('2026-01-10T00:00:00Z', 1)).toEqual([
      { pool_id: '1', caip2: 'eip155:1', vm: 'evm', pool_ref: '01'.repeat(20) },
    ]);
    expect(await ask('2026-01-10T00:00:00Z', 5, [])).toEqual([]);

    const row = (poolId: string, pct: string | null, at: string) =>
      ({
        poolId,
        source: 'geckoterminal',
        lockedLiquidityPct: pct,
        findings: pct === null ? { unavailable: 'no figure' } : {},
        checkedAt: new Date(at),
      }) as const;
    await upsertPoolRisks(worker, [row('1', '12.5', '2026-01-02T00:00:00Z'), row('2', null, '2026-01-05T00:00:00Z')]);
    await upsertPoolRisks(worker, [row('1', '12.5', '2026-01-02T00:00:00Z')]);
    await upsertPoolRisks(worker, [row('1', '99', '2026-01-01T00:00:00Z')]);
    // A failed read keeps the figure measured before; a settled "no figure" replaces it.
    await upsertPoolRisks(worker, [
      { ...row('1', null, '2026-01-03T00:00:00Z'), findings: { unavailable: 'status 500', transient: true } },
    ]);
    const storedLock = async () =>
      (
        await sql<{ p: string; observed_at: Date; checked_at: Date }>`
        SELECT locked_liquidity_pct::text AS p, observed_at, checked_at
        FROM market.pool_risks WHERE pool_id = 1`.execute(owner)
      ).rows[0];
    expect(await storedLock()).toEqual({
      p: '12.5',
      observed_at: new Date('2026-01-02T00:00:00Z'),
      checked_at: new Date('2026-01-03T00:00:00Z'),
    });
    // Repeated failures preserve observation time; an older success cannot overwrite the latest attempt.
    await upsertPoolRisks(worker, [{ ...row('1', null, '2026-01-03T12:00:00Z'), findings: { transient: true } }]);
    await upsertPoolRisks(worker, [row('1', '99', '2026-01-03T06:00:00Z')]);
    expect(await storedLock()).toEqual({
      p: '12.5',
      observed_at: new Date('2026-01-02T00:00:00Z'),
      checked_at: new Date('2026-01-03T12:00:00Z'),
    });
    expect((await ask('2026-01-03T06:00:00Z')).map((t) => t.pool_id)).toEqual(['3', '4']);
    await upsertPoolRisks(worker, [row('1', '12.5', '2026-01-04T00:00:00Z')]);
    expect((await storedLock())?.observed_at).toEqual(new Date('2026-01-04T00:00:00Z'));
    const { rows: stored } = await sql<{ pool_id: string; locked_liquidity_pct: string | null }>`
      SELECT pool_id::text, locked_liquidity_pct::text FROM market.pool_risks ORDER BY pool_id`.execute(owner);
    expect(stored).toEqual([
      { pool_id: '1', locked_liquidity_pct: '12.5' },
      { pool_id: '2', locked_liquidity_pct: null },
    ]);
    // Pool 3 and 4 have no row, pool 1 is the stalest of those read.
    expect((await ask('2026-01-10T00:00:00Z')).map((t) => t.pool_id)).toEqual(['3', '4', '1', '2']);
    expect((await ask('2026-01-05T00:00:00Z')).map((t) => t.pool_id)).toEqual(['3', '4', '1']);
    await sql`UPDATE market.pools SET status = 'disabled', status_reason = 'test' WHERE pool_id = 3`.execute(owner);
    expect((await ask('2026-01-05T00:00:00Z')).map((t) => t.pool_id)).toEqual(['4', '1']);
    await sql`UPDATE market.pools SET status = 'discovered', status_reason = NULL WHERE pool_id = 3`.execute(owner);
    await sql`DELETE FROM market.pool_risks`.execute(owner);
  });

  it('keeps one rate per currency and replaces it by a newer observation only', async () => {
    const at = (iso: string) => new Date(iso);
    await upsertFiatRates(worker, [
      { currency: 'EUR', rate: '0.889912', observedAt: at('2026-11-05T10:00:00Z') },
      { currency: 'IDR', rate: '18132.167129', observedAt: at('2026-11-05T10:00:00Z') },
    ]);
    await upsertFiatRates(worker, [{ currency: 'EUR', rate: '0.9', observedAt: at('2026-11-05T09:00:00Z') }]);
    await upsertFiatRates(worker, [{ currency: 'IDR', rate: '18140', observedAt: at('2026-11-05T11:00:00Z') }]);
    const { rows } = await sql<{ currency: string; rate: string }>`
      SELECT currency, rate::text FROM asset.fiat_rates ORDER BY currency`.execute(owner);
    expect(rows).toEqual([
      { currency: 'EUR', rate: '0.889912' },
      { currency: 'IDR', rate: '18140' },
    ]);
    await expect(
      upsertFiatRates(worker, [{ currency: 'GBP', rate: '0', observedAt: at('2026-11-05T11:00:00Z') }]),
    ).rejects.toThrow();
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

  it('lists the tokens without a risk row first, then the stalest, and keeps the newer check', async () => {
    const ask = (olderThan: string, limit = 10, now = olderThan) =>
      readRiskTargets(worker, {
        source: 'goplus',
        caip2: ['eip155:1'],
        olderThan: new Date(olderThan),
        now: new Date(now),
        limit,
      });
    expect((await ask('2026-01-10T00:00:00Z')).map((t) => t.token_id)).toEqual(['1', '2']);
    expect(await ask('2026-01-10T00:00:00Z', 1)).toEqual([
      { token_id: '1', caip2: 'eip155:1', vm: 'evm', address: '11'.repeat(20), attempts: 0 },
    ]);
    expect(
      await readRiskTargets(worker, { source: 'goplus', caip2: [], olderThan: new Date(), now: new Date(), limit: 5 }),
    ).toEqual([]);

    const row = (tokenId: string, verdict: 'ok' | 'blocked' | 'unknown', at: string) =>
      ({
        tokenId,
        source: 'goplus',
        verdict,
        buyTaxBps: null,
        sellTaxBps: 30,
        findings: { checks: [] },
        checkedAt: new Date(at),
        attempts: 0,
        retryAt: null,
      }) as const;
    await upsertRisks(worker, [row('1', 'ok', '2026-01-02T00:00:00Z')]);
    await upsertRisks(worker, [row('1', 'ok', '2026-01-02T00:00:00Z'), row('2', 'ok', '2026-01-05T00:00:00Z')]);
    await upsertRisks(worker, [row('1', 'blocked', '2026-01-01T00:00:00Z')]);
    const { rows: stored } = await sql<{
      token_id: string;
      verdict: string;
      buy_tax_bps: number | null;
      sell_tax_bps: number | null;
    }>`SELECT token_id::text, verdict, buy_tax_bps, sell_tax_bps FROM asset.risks ORDER BY token_id`.execute(owner);
    expect(stored).toEqual([
      { token_id: '1', verdict: 'ok', buy_tax_bps: null, sell_tax_bps: 30 },
      { token_id: '2', verdict: 'ok', buy_tax_bps: null, sell_tax_bps: 30 },
    ]);
    // Token 2 was checked on the 5th, token 1 on the 2nd: only token 1 is stale for a bound on the 3rd.
    expect((await ask('2026-01-03T00:00:00Z')).map((t) => t.token_id)).toEqual(['1']);
    expect(await ask('2026-01-01T00:00:00Z')).toEqual([]);

    // A fallback is due only for tokens its owner settled on unknown: token 2 is read, token 1 is not.
    await upsertRisks(worker, [{ ...row('2', 'unknown', '2026-01-06T00:00:00Z'), source: 'honeypot' }]);
    await upsertRisks(worker, [{ ...row('1', 'ok', '2026-01-06T00:00:00Z'), source: 'honeypot' }]);
    expect(
      (
        await readRiskTargets(worker, {
          source: 'geckoterminal',
          caip2: ['eip155:1'],
          after: { 'eip155:1': 'honeypot' },
          olderThan: new Date('2026-01-10T00:00:00Z'),
          now: new Date('2026-01-10T00:00:00Z'),
          limit: 10,
        })
      ).map((t) => t.token_id),
    ).toEqual(['2']);

    // A failed read waits for its retry time, whatever its age, and comes back with its attempt count.
    await upsertRisks(worker, [
      { ...row('2', 'unknown', '2026-01-06T00:00:00Z'), attempts: 2, retryAt: new Date('2026-01-20T00:00:00Z') },
    ]);
    expect((await ask('2026-01-03T00:00:00Z', 10, '2026-01-10T00:00:00Z')).map((t) => t.token_id)).toEqual(['1']);
    const retry = await ask('2026-01-01T00:00:00Z', 10, '2026-01-21T00:00:00Z');
    expect(retry.map((t) => [t.token_id, t.attempts])).toEqual([['2', 2]]);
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
