import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createMigrator, writeBackfill } from '../../src/index.ts';
import type { DB } from '../../src/schema.ts';
import { MIGRATED, poolTracker } from '../index.ts';

// A wallet's backfilled holdings and ledger are written by the worker once, whatever the retries.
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

const P = '01900000-0000-7000-8000-00000000000a';
const FIXTURE = `
INSERT INTO market.positions (position_id, chain_no, variant_id, position_model, pool_id, position_ref, owner, status,
  block_number) OVERRIDING SYSTEM VALUE VALUES (1, 1, 1, 'nft', 1, '\\x01', decode(repeat('04', 20), 'hex'), 'open', 1);
INSERT INTO users.principals (id) VALUES ('${P}');
INSERT INTO wallet.wallets (id, principal_id, vm, address, kind, origin)
  VALUES ('${P}', '${P}', 'evm', decode(repeat('04', 20), 'hex'), 'imported', 'imported');`;
describe('wallet backfill', () => {
  const pools = poolTracker();
  const database = `wallet_backfill_${randomUUID().replaceAll('-', '')}`;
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
    await pool.query(FIXTURE);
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
  const move = (kind: 'open' | 'add' | 'remove', amount: bigint, event: number, valueUsd: string | null = '5') => ({
    kind,
    tokenId: '1',
    amount,
    valueUsd,
    valueState: valueUsd === null ? ('unavailable' as const) : ('exact' as const),
    blockNumber: 10n + BigInt(event),
    txHash: Buffer.alloc(32, event + 1),
    eventIndex: event,
    occurredAt: day(2 + event),
  });
  const write = (closedAt: Date | null, moves = [move('open', 7n, 0), move('add', 3n, 1, null)]) =>
    writeBackfill(db as Kysely<DB>, {
      principalId: P,
      walletId: P,
      chainNo: 1,
      holdings: [{ positionId: '1', openedAt: day(1), closedAt, partial: closedAt === null, moves }],
    });
  const count = async (table: string) => Number((await pool.query(`SELECT count(*) FROM ${table}`)).rows[0].count);

  it('writes a wallet with no holdings as nothing', async () => {
    expect(await writeBackfill(db as Kysely<DB>, { principalId: P, walletId: P, chainNo: 1, holdings: [] })).toEqual({
      holdings: 0,
      moves: 0,
    });
    expect(await count('portfolio.holdings')).toBe(0);
  });

  it('writes the same rows when run twice, a figure it could not value left missing', async () => {
    await write(null);
    await write(null);
    expect(await count('portfolio.holdings')).toBe(1);
    expect(await count('portfolio.ledger')).toBe(2);
    const rows = (
      await pool.query(
        'SELECT kind, amount::text, value_usd::text, value_state FROM portfolio.ledger ORDER BY event_index',
      )
    ).rows;
    expect(rows).toEqual([
      { kind: 'open', amount: '7', value_usd: '5', value_state: 'exact' },
      { kind: 'add', amount: '3', value_usd: null, value_state: 'unavailable' },
    ]);
  });

  it('closes a holding the logs now show closed, once, and never reopens it', async () => {
    await write(day(9), [move('open', 7n, 0), move('add', 3n, 1, null), move('remove', -10n, 2)]);
    await write(day(9), [move('open', 7n, 0), move('add', 3n, 1, null), move('remove', -10n, 2)]);
    await write(null);
    const { rows } = await pool.query('SELECT status, closed_at, revision::int AS revision FROM portfolio.holdings');
    expect(rows).toEqual([{ status: 'closed', closed_at: day(9), revision: 1 }]);
    expect(await count('portfolio.ledger')).toBe(3);
  });
});
