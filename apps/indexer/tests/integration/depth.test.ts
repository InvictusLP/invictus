import { EMPTY_TICK_DEPTH, foldTickDepth, tickPointsSchema } from '@invictus/data';
import { startCheckpoint } from '@invictus/db';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { LiquidityEvent } from '../../src/engine/indexing/context.ts';
import { flush, type PoolDirectory } from '../../src/engine/store/flush.ts';
import { rollback } from '../../src/engine/store/rollback.ts';
import { CHAIN_NO, createTestDatabase, type TestDatabase } from './database.ts';
import { liquidityAt, outputOf, POOLS, swapAt } from './fixtures.ts';

const [A, B] = POOLS as [string, string];
const refs = POOLS.map((pool) => Buffer.from(pool.slice(2), 'hex'));
const key = { chainNo: CHAIN_NO, dataset: 'swaps', scope: '' };
const FORK_BOUND = 64;

/** Mints and burns across several ticks of two pools, in blocks 10 to 14. */
const canonical: LiquidityEvent[] = [
  liquidityAt(A, 10, 1, -120, 120, 1000n),
  liquidityAt(A, 10, 2, -60, 60, 500n),
  liquidityAt(B, 11, 3, 0, 180, 70n),
  liquidityAt(A, 12, 4, -60, 60, -200n),
  liquidityAt(A, 13, 5, 60, 240, 30n),
  liquidityAt(A, 14, 6, -120, 120, -1000n),
];
/** What a fork adds after block 14: orphaned when the chain returns to block 14. */
const orphaned: LiquidityEvent[] = [
  liquidityAt(A, 15, 7, -300, -120, 9n),
  liquidityAt(A, 16, 8, 60, 240, -30n),
  liquidityAt(B, 16, 9, 0, 180, -70n),
];
const tipAt = (block: number) => ({ block: BigInt(block), hash: Buffer.alloc(32, block) });

describe('pool depth', () => {
  let databases: TestDatabase[] = [];
  let directory: PoolDirectory;

  const open = async (): Promise<TestDatabase> => {
    const database = await createTestDatabase(inject('databaseUrl'), refs);
    databases.push(database);
    await startCheckpoint(database.indexer, key);
    return database;
  };
  const write = (database: TestDatabase, expect: bigint, block: number, events: readonly LiquidityEvent[]) =>
    flush({
      db: database.indexer,
      chainNo: CHAIN_NO,
      expect,
      tip: tipAt(block),
      output: outputOf([], events),
      directory,
      forkBound: FORK_BOUND,
    });
  const depths = async (database: TestDatabase) =>
    await database.owner
      .selectFrom('market.pool_depth')
      .select(['pool_id', 'grid', 'points', 'state', 'reason'])
      .orderBy('pool_id')
      .execute();
  /** The distribution of a pool rebuilt from the events alone. */
  const rebuilt = (pool: string, events: readonly LiquidityEvent[]) => {
    const depth = foldTickDepth(
      EMPTY_TICK_DEPTH,
      events.filter((e) => e.pool === pool),
    );
    return depth.state === 'exact' ? depth.points : [];
  };

  beforeAll(async () => {
    const first = await open();
    const { rows } = await sql<{
      pool_id: string;
      pool_ref: Buffer;
    }>`SELECT pool_id, pool_ref FROM market.pools`.execute(first.owner);
    directory = new Map(
      rows.map((row) => [
        `0x${row.pool_ref.toString('hex')}`,
        { poolId: String(row.pool_id), decimals0: 18, decimals1: 6 },
      ]),
    );
  }, 120_000);

  afterAll(async () => {
    await Promise.all(databases.map((database) => database.close()));
    databases = [];
  }, 120_000);

  it('stores what one batch of the events gives, however the batches were cut, equal to a rebuild from the events', async () => {
    const [split, whole] = [await open(), await open()];
    await write(split, 0n, 10, canonical.slice(0, 2));
    await write(split, 1n, 12, canonical.slice(2, 4));
    await write(split, 2n, 14, canonical.slice(4));
    await write(whole, 0n, 14, canonical);

    const stored = await depths(split);
    expect(stored).toEqual(await depths(whole));
    expect(stored.map((row) => [row.pool_id, row.grid, row.state, row.points])).toEqual([
      ['1', 'ticks', 'exact', rebuilt(A, canonical)],
      ['2', 'ticks', 'exact', rebuilt(B, canonical)],
    ]);
    expect(rebuilt(A, canonical)).toEqual([
      { tick: -60, net: '300' },
      { tick: 60, net: '-270' },
      { tick: 240, net: '-30' },
    ]);
  }, 120_000);

  it('restores the prior distribution when a reorg removes later blocks', async () => {
    const [forked, plain] = [await open(), await open()];
    await write(forked, 0n, 14, canonical);
    await write(forked, 1n, 16, orphaned);
    expect(await depths(forked)).not.toEqual(await depths(plain));
    await write(plain, 0n, 14, canonical);

    await rollback({ db: forked.indexer, chainNo: CHAIN_NO, expect: 2n, to: tipAt(14), directory });

    expect(await depths(forked)).toEqual(await depths(plain));
    const changes = (database: TestDatabase) =>
      database.owner
        .selectFrom('market.pool_depth_changes')
        .select(['pool_id', 'block_number', 'event_index'])
        .orderBy('pool_id')
        .orderBy('block_number')
        .orderBy('event_index')
        .execute();
    expect(await changes(forked)).toEqual(await changes(plain));
  }, 120_000);

  it('applies a replayed change once and forgets a change older than a reorg can reach', async () => {
    const database = await open();
    await write(database, 0n, 14, canonical);
    const before = await depths(database);
    await write(database, 1n, 14, canonical); // the audit repairs a range it already folded
    expect(await depths(database)).toEqual(before);

    await write(database, 2n, 200, [liquidityAt(A, 200, 1, 0, 60, 1n)]);
    const late = await depths(database);
    await write(database, 3n, 200, [liquidityAt(A, 50, 2, 0, 60, 1n)]); // older than the tip by more than the bound
    expect(await depths(database)).toEqual(late);
    const kept = await database.owner.selectFrom('market.pool_depth_changes').select('block_number').execute();
    expect(kept.map((row) => row.block_number)).toEqual(['200']);
  }, 120_000);

  it('stores a distribution over the size bound as unavailable, empty, and keeps it so', async () => {
    const database = await open();
    const wide = Array.from({ length: 6000 }, (_, i) =>
      liquidityAt(A, 20 + Math.floor(i / 500), i + 1, 2 * i, 2 * i + 1, 10n ** 30n),
    );
    await write(database, 0n, 40, wide);
    expect((await depths(database)).map((row) => [row.state, row.reason, row.points])).toEqual([
      ['unavailable', 'too-many-points', []],
    ]);
    await write(database, 1n, 41, [liquidityAt(A, 41, 1, 0, 1, -(10n ** 30n))]);
    expect((await depths(database))[0]?.state).toBe('unavailable');
  }, 120_000);

  it('drops the depth of a pool whose creation a reorg removed', async () => {
    const database = await open();
    await sql`UPDATE market.pools SET created_block = 15 WHERE pool_id = 2`.execute(database.owner);
    await write(
      database,
      0n,
      14,
      canonical.filter((e) => e.pool === A),
    );
    await write(
      database,
      1n,
      16,
      orphaned.filter((e) => e.pool === B),
    );
    await rollback({ db: database.indexer, chainNo: CHAIN_NO, expect: 2n, to: tipAt(14), directory });
    expect((await depths(database)).map((row) => row.pool_id)).toEqual(['1']);
  }, 120_000);

  it('gives a pool back the liquidity that orphaned mints added when no swap was orphaned', async () => {
    const database = await open();
    await flush({
      db: database.indexer,
      chainNo: CHAIN_NO,
      expect: 0n,
      tip: tipAt(14),
      output: outputOf(
        [swapAt(A, 28, 1, 2n ** 96n, 10n)],
        canonical.filter((e) => e.pool === A),
      ),
      directory,
      forkBound: FORK_BOUND,
    });
    await write(database, 1n, 16, [liquidityAt(A, 16, 8, -60, 60, 500n), liquidityAt(A, 16, 9, 600, 900, 70n)]);
    // The handler moved the active liquidity of the orphaned mint into the state, under the orphaned revision.
    await sql`UPDATE market.pool_state SET liquidity = liquidity + 500, block_number = 16, revision = 99999999999 WHERE pool_id = 1`.execute(
      database.owner,
    );

    const changed = await rollback({ db: database.indexer, chainNo: CHAIN_NO, expect: 2n, to: tipAt(14), directory });

    expect(changed).toEqual(['1']);
    const state = await sql<{ liquidity: string; block_number: string; revision: string }>`
      SELECT liquidity, block_number, revision FROM market.pool_state WHERE pool_id = 1`.execute(database.owner);
    expect(state.rows).toEqual([{ liquidity: '1000000', block_number: '14', revision: String(14n * 2n ** 32n) }]);
  }, 120_000);

  it('keeps the liquidity that canonical mints added after the last remaining swap', async () => {
    const database = await open();
    const swap = (block: number, n: number) => outputOf([swapAt(A, block * 2, n, 2n ** 96n, 10n)]);
    const put = (expect: bigint, block: number, output: ReturnType<typeof outputOf>) =>
      flush({
        db: database.indexer,
        chainNo: CHAIN_NO,
        expect,
        tip: tipAt(block),
        output,
        directory,
        forkBound: FORK_BOUND,
      });
    await put(0n, 10, swap(10, 1));
    await write(database, 1n, 12, [liquidityAt(A, 12, 2, -60, 60, 500n), liquidityAt(A, 12, 3, 600, 900, 70n)]);
    // The handler added the in-range mint to the state after the swap's liquidity.
    await sql`UPDATE market.pool_state SET liquidity = liquidity + 500 WHERE pool_id = 1`.execute(database.owner);
    await put(2n, 16, swap(16, 4));

    await rollback({ db: database.indexer, chainNo: CHAIN_NO, expect: 3n, to: tipAt(14), directory });

    const state = await sql<{ liquidity: string }>`SELECT liquidity FROM market.pool_state WHERE pool_id = 1`.execute(
      database.owner,
    );
    expect(state.rows).toEqual([{ liquidity: '1000500' }]);
  }, 120_000);

  it('never stores a distribution larger than the column allows, for the widest numbers', async () => {
    const database = await open();
    const points: { tick: number; net: string }[] = [];
    const net = `-${'9'.repeat(38)}`;
    while (tickPointsSchema.safeParse([...points, { tick: -887_272 + points.length, net }]).success)
      points.push({ tick: -887_272 + points.length, net });
    expect(points.length).toBeGreaterThan(1000);
    await sql`INSERT INTO market.pool_depth (pool_id, grid, block_number, points) VALUES (1, 'ticks', 1, ${JSON.stringify(points)}::jsonb)`.execute(
      database.owner,
    );
    const { rows } = await sql<{ size: number }>`SELECT pg_column_size(points) AS size FROM market.pool_depth`.execute(
      database.owner,
    );
    expect(rows[0]?.size).toBeLessThanOrEqual(262_144);
  }, 120_000);
});
