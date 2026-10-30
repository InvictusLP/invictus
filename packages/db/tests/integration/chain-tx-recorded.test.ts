import { randomUUID } from 'node:crypto';
import { type Insertable, Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ChainBatch, chainTx, createMigrator, type DB, startCheckpoint } from '../../src/index.ts';
import type { PoolState, Swaps } from '../../src/schema.ts';
import recorded from '../fixtures/robinhood-swaps.json' with { type: 'json' };

// Four Swap logs read from Robinhood Chain (chain id 4663): one Uniswap v3 pool and two v4 pools, with the block hash
// and timestamp of each block. `args` are the event arguments read by hand from the same logs.
const url = process.env.TEST_DATABASE_URL;
if (!url) console.warn('Skipping database integration tests: TEST_DATABASE_URL is unset');

const CHAIN_NO = 2;
const hex = (value: string) => Buffer.from(value.slice(2), 'hex');
const words = (data: string) => (data.slice(2).match(/.{64}/g) ?? []).map((w) => BigInt(`0x${w}`));

// The decode a batch needs, written out for the test: v3 and v4 Swap data are consecutive 32-byte words (amount0,
// amount1, sqrtPriceX96, liquidity, tick, and for v4 the fee). The v4 event carries the swapper's deltas, the
// table the pool's, so v4 amounts are negated.
const toSwap = (entry: (typeof recorded)[number], poolId: string): Insertable<Swaps> => {
  const w = words(entry.log.data);
  const v4 = entry.variant === 'v4';
  const sign = v4 ? -1n : 1n;
  return {
    chain_no: CHAIN_NO,
    block_time: new Date(entry.log.blockTimestamp * 1000),
    block_hash: hex(entry.log.blockHash),
    tx_hash: hex(entry.log.transactionHash),
    event_ordinal: entry.log.logIndex,
    block_number: String(entry.log.blockNumber),
    tx_index: entry.log.transactionIndex,
    event_index: entry.log.logIndex,
    pool_id: poolId,
    amount0: String(sign * BigInt.asIntN(256, w[0] as bigint)),
    amount1: String(sign * BigInt.asIntN(256, w[1] as bigint)),
    sqrt_price: String(w[2]),
    liquidity: String(w[3]),
    tick: Number(BigInt.asIntN(24, w[4] as bigint)),
    fee_ppb: v4 ? String((w[5] as bigint) * 1000n) : null, // v4 fees are in millionths
    decoder_rev: 1,
  };
};

describe.skipIf(!url)('chain-tx on recorded Robinhood swaps', () => {
  const database = `chain_tx_recorded_${randomUUID().replaceAll('-', '')}`;
  let admin: pg.Pool;
  let owner: Kysely<DB>;
  let indexer: Kysely<DB>;
  const pools: pg.Pool[] = [];

  const connect = (role?: string) => {
    const testUrl = new URL(url as string);
    testUrl.pathname = `/${database}`;
    const pool = new pg.Pool({ connectionString: testUrl.href, max: 2 });
    if (role) pool.on('connect', (c) => void c.query(`SET ROLE ${role}`));
    pools.push(pool);
    return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  };

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: url });
    await admin.query(`CREATE DATABASE ${database}`);
    await admin.query(`GRANT CONNECT, CREATE ON DATABASE ${database} TO migrator`);
    owner = connect();
    expect((await createMigrator(owner as unknown as Kysely<unknown>).migrateToLatest()).error).toBeUndefined();
    // The pools' identities are the recorded ones; their tokens are stand-ins, as no token appears in a Swap log.
    await sql`
      INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
        VALUES (${CHAIN_NO}, 'eip155:4663', 'robinhood', 'evm', 'Robinhood Chain', 1, 1, 1000)`.execute(owner);
    await sql`
      INSERT INTO dex.protocols (slug, name) VALUES ('uniswap', 'Uniswap')`.execute(owner);
    await sql`
      INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue,
        has_hooks) VALUES (1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable', false),
        (1, 'v4', 'evm', 'tick', 'singleton', 'nft', 'dynamic', 'claimable', true)`.execute(owner);
    await sql`
      INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source)
        VALUES (${CHAIN_NO}, 'evm', 1, 'uniswap-v3', 'test'), (${CHAIN_NO}, 'evm', 2, 'uniswap-v4', 'test')`.execute(
      owner,
    );
    await sql`
      INSERT INTO asset.tokens (chain_no, vm, standard, address)
        VALUES (${CHAIN_NO}, 'evm', 'erc20', decode(repeat('11', 20), 'hex')),
               (${CHAIN_NO}, 'evm', 'erc20', decode(repeat('22', 20), 'hex'))`.execute(owner);
    await sql`
      INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
        VALUES (${CHAIN_NO}, 1, 2, 2, 'address_order', 'high', 1)`.execute(owner);
    for (const ref of new Set(
      recorded.map((r) => (r.variant === 'v3' ? r.log.address : (r.log.topics[1] as string))),
    )) {
      const v3 = ref.length === 42;
      await sql`
        INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id,
          token0_id, token1_id, fee_kind, fee_ppb, tick_spacing)
        VALUES (${CHAIN_NO}, ${v3 ? 1 : 2}, 'tick', ${v3 ? 'contract' : 'singleton'}, ${v3 ? 1 : 2}, ${hex(ref)}, 1, 1, 2,
          ${v3 ? 'fixed' : 'dynamic'}, ${v3 ? 3000000 : null}, 60)`.execute(owner);
    }
    indexer = connect('indexer');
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

  it('writes the recorded swaps, the pools latest state, the outbox and the checkpoint as the indexer role', async () => {
    const { rows: poolRows } = await sql<{ pool_id: string; pool_ref: Buffer }>`
      SELECT pool_id, pool_ref FROM market.pools`.execute(owner);
    const idOf = (entry: (typeof recorded)[number]) =>
      poolRows.find((p) =>
        p.pool_ref.equals(hex(entry.variant === 'v3' ? entry.log.address : (entry.log.topics[1] as string))),
      )?.pool_id as string;

    const swaps = recorded.map((entry) => toSwap(entry, idOf(entry)));
    const latest = new Map<string, Insertable<PoolState>>();
    for (const s of swaps) {
      latest.set(String(s.pool_id), {
        pool_id: s.pool_id,
        block_number: s.block_number,
        block_time: s.block_time,
        sqrt_price: s.sqrt_price ?? null,
        tick: s.tick ?? null,
        liquidity: s.liquidity ?? null,
        fee_ppb: s.fee_ppb ?? null,
        reserve0: null,
        reserve1: null,
        active_bin_id: null,
        revision: s.block_number, // the block of the state: a later state has a higher revision
      });
    }
    const roles: string[] = [];
    await startCheckpoint(indexer, { chainNo: CHAIN_NO, dataset: 'swaps' });
    const batch: ChainBatch = {
      checkpoint: {
        chainNo: CHAIN_NO,
        dataset: 'swaps',
        expect: 0n,
        block: 102095758n,
        hash: hex(recorded[3]?.log.blockHash as string),
      },
      swaps,
      poolStates: [...latest.values()],
      fold: async (inserted, trx) => {
        roles.push((await sql<{ current_user: string }>`SELECT current_user`.execute(trx)).rows[0]?.current_user ?? '');
        return {
          candles: [],
          outbox: inserted.map((s) => ({
            topic: 'swap.recorded',
            key: `${CHAIN_NO}/${s.tx_hash.toString('hex')}/${s.event_index}`,
            payload: { poolId: s.pool_id, blockNumber: s.block_number },
          })),
        };
      },
    };
    await chainTx(indexer, batch);
    expect(roles).toEqual(['indexer']);

    const stored = await sql<Record<string, unknown>>`
      SELECT block_number, event_index, tx_index, encode(tx_hash, 'hex') AS tx_hash, encode(block_hash, 'hex') AS block_hash,
        extract(epoch FROM block_time)::bigint AS block_time, pool_id, amount0, amount1, sqrt_price, liquidity, tick, fee_ppb
      FROM market.swaps ORDER BY block_number, event_index`.execute(owner);
    expect(stored.rows).toEqual(
      recorded.map((r, i) => {
        const s = swaps[i] as Insertable<Swaps>;
        return {
          block_number: String(r.log.blockNumber),
          event_index: r.log.logIndex,
          tx_index: r.log.transactionIndex,
          tx_hash: r.log.transactionHash.slice(2),
          block_hash: r.log.blockHash.slice(2),
          block_time: String(r.log.blockTimestamp),
          pool_id: s.pool_id,
          amount0: s.amount0,
          amount1: s.amount1,
          sqrt_price: r.args.sqrtPriceX96,
          liquidity: r.args.liquidity,
          tick: r.args.tick,
          fee_ppb: 'fee' in r.args ? String(Number(r.args.fee) * 1000) : null,
        };
      }),
    );
    // The recorded amounts are the hand-read ones, in the pool's view: v3 as logged, v4 negated.
    expect(stored.rows.map((r) => r.amount0)).toEqual(
      recorded.map((r) => (r.variant === 'v3' ? r.args.amount0 : String(-BigInt(r.args.amount0)))),
    );

    // Two v4 swaps hit the same pool: its state is the later one.
    const states = await sql<{
      pool_id: string;
      block_number: string;
      sqrt_price: string;
      tick: number;
      revision: string;
    }>`
      SELECT pool_id, block_number, sqrt_price, tick, revision FROM market.pool_state ORDER BY block_number`.execute(
      owner,
    );
    expect(states.rows).toHaveLength(3);
    expect(states.rows.at(-1)).toMatchObject({
      block_number: '102095758',
      sqrt_price: recorded[3]?.args.sqrtPriceX96,
      tick: recorded[3]?.args.tick,
      revision: '102095758',
    });

    const outbox = await sql<{ topic: string; key: string }>`SELECT topic, key FROM system.outbox ORDER BY id`.execute(
      owner,
    );
    expect(outbox.rows).toHaveLength(4);
    expect(new Set(outbox.rows.map((r) => r.key)).size).toBe(4);

    const checkpoint = await sql<{ cursor_block: string; cursor_hash: Buffer; revision: string }>`
      SELECT cursor_block, cursor_hash, revision FROM network.checkpoints WHERE chain_no = ${CHAIN_NO}`.execute(owner);
    expect(checkpoint.rows[0]).toMatchObject({ cursor_block: '102095758', revision: '1' });
    expect(checkpoint.rows[0]?.cursor_hash.equals(hex(recorded[3]?.log.blockHash as string))).toBe(true);
  });
});
