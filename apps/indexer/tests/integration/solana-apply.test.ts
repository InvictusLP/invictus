import { base58, fromBase58, meteora, raydium } from '@invictus/protocols';
import { meteoraDammPools, raydiumClmmPool } from '@invictus/protocols/tests';
import { sql } from 'kysely';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { createApply, loadFollowedPools } from '../../src/chains/solana/apply.ts';
import { registerSolanaPools } from '../../src/chains/solana/register.ts';
import type { SwapSource } from '../../src/chains/solana/source.ts';
import { createTestDatabase, type TestDatabase } from './database.ts';

const SOLANA = 8;
const POOL = base58(new Uint8Array(32).fill(7));
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const clmm = raydium.raydiumPrograms.find((entry) => entry.variant === 'clmm')?.address ?? '';
const decoded = raydium.decodeClmmPool(raydiumClmmPool, clmm);
if (!decoded.ok) throw new Error('fixture does not decode');
const { tokenMint0, tokenMint1 } = decoded.pool;
const mint = { owner: TOKEN, lamports: 1n, data: new Uint8Array(82) };
const account = { owner: raydiumClmmPool.owner, lamports: 1n, data: raydiumClmmPool.data };
const signature = (n: number) => base58(new Uint8Array(64).fill(n));

describe('applying a changed Solana pool account', () => {
  const databases: TestDatabase[] = [];
  afterAll(async () => {
    await Promise.all(databases.map((database) => database.close()));
  });

  async function seeded() {
    const database = await createTestDatabase(inject('databaseUrl'), []);
    databases.push(database);
    const program = Buffer.from(fromBase58(clmm) as Uint8Array);
    await database.owner.transaction().execute(async (trx) => {
      await sql`
        INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
        VALUES (${SOLANA}, 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'solana', 'svm', 'Solana', 1, 1, 1000)`.execute(
        trx,
      );
      await sql`INSERT INTO dex.protocols (slug, name) VALUES ('raydium', 'Raydium')`.execute(trx);
      await sql`
        INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue, has_hooks)
        VALUES (2, 'clmm', 'svm', 'tick', 'account', 'nft', 'fixed', 'claimable', false)`.execute(trx);
      await sql`
        INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source)
        VALUES (${SOLANA}, 'svm', 3, 'raydium-clmm', 'test')`.execute(trx);
      await sql`
        INSERT INTO dex.contracts (deployment_id, role, vm, address) VALUES (3, 'program', 'svm', ${program})`.execute(
        trx,
      );
    });
    const { loadSolanaDeployments } = await import('../../src/chains/solana/register.ts');
    const deployments = await loadSolanaDeployments(database.indexer, SOLANA);
    await registerSolanaPools(database.indexer, SOLANA, deployments, [
      {
        address: POOL,
        pool: account,
        mints: new Map([
          [tokenMint0, mint],
          [tokenMint1, mint],
        ]),
        slot: 1,
        observedAt: new Date(0),
      },
    ]);
    await sql`UPDATE asset.tokens SET decimals = 9 WHERE chain_no = ${SOLANA} AND address = ${Buffer.from(fromBase58(tokenMint0) as Uint8Array)}`.execute(
      database.owner,
    );
    await sql`UPDATE asset.tokens SET decimals = 6 WHERE chain_no = ${SOLANA} AND address = ${Buffer.from(fromBase58(tokenMint1) as Uint8Array)}`.execute(
      database.owner,
    );
    return database;
  }

  it('reports compounding refusals at registration and excludes legacy pools before replay', async () => {
    const database = await seeded();
    await sql`INSERT INTO dex.protocols (slug, name) VALUES ('meteora', 'Meteora')`.execute(database.owner);
    await sql`
      INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue, has_hooks)
      VALUES (3, 'damm-v2', 'svm', 'ranged', 'account', 'nft', 'dynamic', 'claimable', false)`.execute(database.owner);
    await sql`
      INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source)
      VALUES (${SOLANA}, 'svm', 4, 'meteora-damm', 'test')`.execute(database.owner);
    const first = meteoraDammPools.accounts[0];
    if (first === undefined) throw new Error('missing DAMM fixture');
    const supported = { owner: first.owner, data: first.data, lamports: 1n };
    const decoded = meteora.decodeDammPool(supported, meteora.dammV2Program.address);
    if (!decoded.ok) throw new Error('invalid DAMM fixture');
    const data = first.data.slice();
    data[484] = 2;
    const compounding = { ...supported, data };
    const deployments = new Map([[supported.owner, { id: 4, variantId: 4, family: 'ranged', poolModel: 'account' }]]);
    const registration = (n: number, pool = supported) => ({
      address: base58(new Uint8Array(32).fill(n)),
      pool,
      mints: new Map([
        [decoded.pool.tokenAMint, mint],
        [decoded.pool.tokenBMint, mint],
      ]),
      slot: 1,
      observedAt: new Date(0),
    });
    const rejected = registration(8, compounding);
    expect(await registerSolanaPools(database.indexer, SOLANA, deployments, [rejected])).toEqual({
      registered: 0,
      refused: [{ pool: rejected.address, reason: 'compounding-damm-v2' }],
    });
    expect((await sql`SELECT 1 FROM market.pools WHERE variant_id = 4`.execute(database.owner)).rows).toEqual([]);
    // Seed the old registration behavior, which admitted both fee modes.
    const legacy = registration(8);
    const kept = registration(9);
    expect(await registerSolanaPools(database.indexer, SOLANA, deployments, [legacy, kept])).toEqual({
      registered: 2,
      refused: [],
    });
    const refusals: unknown[] = [];
    const pools = await loadFollowedPools(database.indexer, SOLANA, {
      read: async (keys) => {
        expect(keys).toEqual([kept.address, legacy.address]);
        return { slot: 2, accounts: [supported, compounding] };
      },
      refused: (refusal) => refusals.push(refusal),
    });
    expect(pools.map((pool) => pool.key)).toEqual([kept.address, POOL]);
    expect(refusals).toEqual([{ pool: legacy.address, reason: 'compounding-damm-v2' }]);
    const asked: string[] = [];
    const apply = createApply({
      db: database.indexer,
      chainNo: SOLANA,
      pools: () => pools,
      source: async (pool) => {
        asked.push(pool.key);
        return { swaps: [], refused: [], cursor: undefined, gap: false, calls: 0 };
      },
      now: () => 0,
      refused: () => undefined,
      gap: () => undefined,
    });
    const changes = [
      { key: legacy.address, slot: 2, account: compounding },
      { key: kept.address, slot: 2, account: supported },
    ];
    await apply(changes);
    await apply(changes);
    expect(asked).toEqual([kept.address, kept.address]);
  });

  it('stores the pool state and the new swaps once, and keeps the cursor for the next read', async () => {
    const database = await seeded();
    const pools = await loadFollowedPools(database.indexer, SOLANA, {
      read: async () => {
        throw new Error('CLMM needs no preflight read');
      },
      refused: () => {
        throw new Error('unexpected refusal');
      },
    });
    expect(pools.map((pool) => [pool.key, pool.variant, pool.decimals0, pool.decimals1])).toEqual([
      [POOL, 'clmm', 9, 6],
    ]);
    const asked: (string | undefined)[] = [];
    const source: SwapSource = async (pool, cursor) => {
      asked.push(cursor);
      return {
        swaps:
          cursor === undefined
            ? [
                {
                  pool: pool.key,
                  signature: signature(1),
                  slot: 466_547_990,
                  ordinal: 0,
                  amount0: 1_000_000_000n,
                  amount1: -150_000_000n,
                  feePpb: null,
                  sender: null,
                  sqrtPrice: 1n << 64n,
                  tick: 0,
                  liquidity: 5n,
                  activeBinId: null,
                  blockHash: new Uint8Array(32).fill(3),
                  timeMs: 1_700_000_000_000,
                },
              ]
            : [],
        refused: [],
        cursor: cursor ?? signature(1),
        gap: false,
        calls: 1,
      };
    };
    const apply = createApply({
      db: database.indexer,
      chainNo: SOLANA,
      pools: () => pools,
      source,
      now: () => 1_700_000_000_000,
      refused: () => undefined,
      gap: () => undefined,
    });
    const change = { key: POOL, slot: 466_547_986, account };
    await apply([change]);
    await apply([{ ...change, slot: 466_547_987 }]);
    expect(asked).toEqual([undefined, signature(1)]);
    const state = await sql<{
      tick: number;
      revision: string;
    }>`SELECT tick, revision::text AS revision FROM market.pool_state`.execute(database.owner);
    expect(state.rows).toEqual([{ tick: -24220, revision: '466547987' }]);
    const swaps = await sql`SELECT 1 FROM market.swaps`.execute(database.owner);
    expect(swaps.rows).toHaveLength(1);
    // A fresh process reads the cursor from the checkpoint instead of starting over.
    const again: (string | undefined)[] = [];
    await createApply({
      db: database.indexer,
      chainNo: SOLANA,
      pools: () => pools,
      source: async (_pool, cursor) => {
        again.push(cursor);
        return { swaps: [], refused: [], cursor, gap: false, calls: 1 };
      },
      now: () => 0,
      refused: () => undefined,
      gap: () => undefined,
    })([change]);
    expect(again).toEqual([signature(1)]);
  });
});
