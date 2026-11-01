import { randomUUID } from 'node:crypto';
import { type Insertable, Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  acquireLease,
  CasError,
  type ChainBatch,
  chainTx,
  createMigrator,
  type DB,
  releaseLease,
  renewLease,
  startCheckpoint,
} from '../../src/index.ts';
import type { Candles, Swaps } from '../../src/schema.ts';

const url = inject('databaseUrl');

const HOUR = 3_600_000;
const bytes = (hex: string, length: number) => Buffer.from(hex.repeat(length), 'hex');

const swap = (pool: number, n: number, blockNumber: number, amount: string): Insertable<Swaps> => ({
  chain_no: 1,
  block_time: new Date(Date.UTC(2026, 0, 1, 0, 0) + blockNumber * 20_000),
  block_hash: bytes('aa', 32),
  tx_hash: bytes(pool.toString(16).padStart(2, '0') + n.toString(16).padStart(2, '0'), 16),
  event_ordinal: 0,
  block_number: String(blockNumber),
  tx_index: 0,
  event_index: 0,
  pool_id: String(pool),
  amount0: amount,
  amount1: `-${amount}`,
  decoder_rev: 1,
});

// An order-independent stand-in for the candle fold: sums, extremes and a count merge the same in any order, and
// the merge reads what is stored through the transaction.
const fold: ChainBatch['fold'] = async (inserted, trx) => {
  const byBucket = new Map<string, Insertable<Candles>>();
  for (const s of inserted) {
    const bucket = new Date(Math.floor(s.block_time.getTime() / HOUR) * HOUR);
    const key = `${s.pool_id}/${bucket.toISOString()}`;
    const price = BigInt(s.block_number);
    const stored =
      byBucket.get(key) ??
      (await trx
        .selectFrom('market.candles_htf')
        .selectAll()
        .where('pool_id', '=', s.pool_id as string)
        .where('resolution', '=', '1h')
        .where('bucket', '=', bucket)
        .executeTakeFirst());
    const volume = BigInt(s.amount0);
    byBucket.set(key, {
      pool_id: s.pool_id,
      resolution: '1h',
      bucket,
      basis: 'swap',
      coverage: 'complete',
      open: String(stored ? (BigInt(stored.low) < price ? stored.low : price) : price),
      high: String(stored && BigInt(stored.high) > price ? stored.high : price),
      low: String(stored && BigInt(stored.low) < price ? stored.low : price),
      close: String(stored && BigInt(stored.high) > price ? stored.high : price),
      volume0: String(BigInt(stored?.volume0 ?? 0) + volume),
      volume1: String(BigInt(stored?.volume1 ?? 0) + volume),
      volume_usd: null,
      usd_coverage: 'none',
      trades: (stored?.trades ?? 0) + 1,
    } as Insertable<Candles>);
  }
  return {
    candles: [...byBucket.values()],
    outbox: inserted.map((s) => ({ topic: 'swap', key: `${s.pool_id}/${s.block_number}`, payload: { n: 1 } })),
  };
};

describe('chain-tx', () => {
  const database = `chain_tx_${randomUUID().replaceAll('-', '')}`;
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

  const batch = (scope: string, expect: bigint, swaps: Insertable<Swaps>[], revision = 1): ChainBatch => ({
    checkpoint: { chainNo: 1, dataset: 'swaps', scope, expect, block: 100n, hash: null },
    swaps,
    poolStates: [{ pool_id: swaps[0]?.pool_id ?? 1, block_number: '100', block_time: new Date(0), revision } as never],
    fold,
  });

  const count = async (table: string) =>
    Number((await sql<{ n: string }>`SELECT count(*) AS n FROM ${sql.table(table)}`.execute(owner)).rows[0]?.n);
  const candles = async (pool: number) =>
    (
      await sql`SELECT resolution, bucket, open, high, low, close, volume0, volume1, trades
               FROM market.candles_htf WHERE pool_id = ${pool} ORDER BY bucket`.execute(owner)
    ).rows;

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

  it('applies a batch once and writes nothing when it is applied again', async () => {
    await startCheckpoint(indexer, { chainNo: 1, dataset: 'swaps', scope: 'twice' });
    const swaps = [swap(1, 1, 10, '5'), swap(1, 2, 11, '7')];
    await chainTx(indexer, batch('twice', 0n, swaps));
    const after = {
      swaps: await count('market.swaps'),
      outbox: await count('system.outbox'),
      candles: await candles(1),
    };
    expect(after.swaps).toBe(2);
    expect(after.candles).toMatchObject([{ volume0: '12', trades: 2 }]);

    await expect(chainTx(indexer, batch('twice', 0n, swaps))).rejects.toBeInstanceOf(CasError);
    // A redelivery that reads the moved checkpoint inserts no swap, so it folds nothing and adds no outbox row.
    await chainTx(indexer, batch('twice', 1n, swaps, 1));
    expect(await count('market.swaps')).toBe(after.swaps);
    expect(await count('system.outbox')).toBe(after.outbox);
    expect(await candles(1)).toEqual(after.candles);
  });

  it('gives the same candles whatever order the batches arrive in', async () => {
    for (const scope of ['in-order-1', 'in-order-2', 'reverse-1', 'reverse-2']) {
      await startCheckpoint(indexer, { chainNo: 1, dataset: 'swaps', scope });
    }
    const first = (pool: number) => [swap(pool, 1, 20, '3'), swap(pool, 2, 21, '4')];
    const second = (pool: number) => [swap(pool, 3, 22, '9'), swap(pool, 4, 23, '1')];
    await chainTx(indexer, batch('in-order-1', 0n, first(2)));
    await chainTx(indexer, batch('in-order-2', 0n, second(2)));
    await chainTx(indexer, batch('reverse-2', 0n, second(3)));
    await chainTx(indexer, batch('reverse-1', 0n, first(3)));
    expect(await candles(3)).toEqual(await candles(2));
    expect(await candles(2)).toMatchObject([{ volume0: '17', trades: 4, high: '23', low: '20' }]);
  });

  it('throws CasError on a stale checkpoint and writes nothing', async () => {
    await startCheckpoint(indexer, { chainNo: 1, dataset: 'swaps', scope: 'stale' });
    const before = [await count('market.swaps'), await count('system.outbox'), await count('market.candles_htf')];
    await expect(chainTx(indexer, batch('stale', 5n, [swap(4, 1, 30, '2')]))).rejects.toBeInstanceOf(CasError);
    expect([await count('market.swaps'), await count('system.outbox'), await count('market.candles_htf')]).toEqual(
      before,
    );
  });

  it('rolls the checkpoint back with everything else when a step fails', async () => {
    await startCheckpoint(indexer, { chainNo: 1, dataset: 'swaps', scope: 'failing' });
    const failing: ChainBatch = {
      ...batch('failing', 0n, [swap(4, 9, 40, '2')]),
      fold: async () => {
        throw new Error('fold failed');
      },
    };
    await expect(chainTx(indexer, failing)).rejects.toThrow('fold failed');
    const { rows } = await sql<{ revision: string }>`
      SELECT revision FROM network.checkpoints WHERE scope = 'failing'`.execute(owner);
    expect(rows[0]?.revision).toBe('0');
    const { rows: swaps } = await sql`
      SELECT 1 FROM market.swaps WHERE tx_hash = ${swap(4, 9, 40, '2').tx_hash}`.execute(owner);
    expect(swaps).toHaveLength(0);
  });

  describe('lease', () => {
    const lease = (holder: string) => ({ kind: 'indexer' as const, scope: 'chain-one', holder });

    it('refuses a second holder while the first has not expired, then hands over after release', async () => {
      expect(await acquireLease(indexer, lease('a'), 60_000)).toBe(true);
      expect(await acquireLease(indexer, lease('b'), 60_000)).toBe(false);
      expect(await renewLease(indexer, lease('b'), 60_000)).toBe(false);
      expect(await renewLease(indexer, lease('a'), 60_000)).toBe(true);
      await releaseLease(indexer, lease('b'));
      expect(await acquireLease(indexer, lease('b'), 60_000)).toBe(false);
      await releaseLease(indexer, lease('a'));
      expect(await acquireLease(indexer, lease('b'), 60_000)).toBe(true);
    });

    it('times a lease from the moment of the write, even in a transaction opened earlier', async () => {
      expect(await acquireLease(indexer, { ...lease('a'), scope: 'late' }, 1)).toBe(true);
      const alive = await indexer.transaction().execute(async (trx) => {
        await sql`SELECT pg_sleep(0.3)`.execute(trx);
        const taken = await acquireLease(trx, { ...lease('b'), scope: 'late' }, 100);
        const { rows } = await sql<{ alive: boolean }>`
          SELECT expires_at > clock_timestamp() AS alive FROM system.indexer_lease WHERE scope = 'late'`.execute(trx);
        return taken && rows[0]?.alive === true;
      });
      expect(alive).toBe(true);
    });

    it('rejects a ttl that is not positive before it queries', async () => {
      for (const ttl of [0, -1, Number.NaN]) {
        await expect(acquireLease(indexer, lease('t'), ttl)).rejects.toBeInstanceOf(RangeError);
        await expect(renewLease(indexer, lease('t'), ttl)).rejects.toBeInstanceOf(RangeError);
      }
    });

    it('lets a lapsed lease be taken and keeps the worker out of the indexer kind', async () => {
      expect(await acquireLease(indexer, { ...lease('a'), scope: 'short' }, 1)).toBe(true);
      await sql`SELECT pg_sleep(0.05)`.execute(indexer);
      expect(await acquireLease(indexer, { ...lease('b'), scope: 'short' }, 60_000)).toBe(true);
      await expect(acquireLease(worker, lease('w'), 60_000)).rejects.toMatchObject({ code: '42501' });
      expect(await acquireLease(worker, { kind: 'refresh', scope: 'r', holder: 'w' }, 60_000)).toBe(true);
    });
  });
});
