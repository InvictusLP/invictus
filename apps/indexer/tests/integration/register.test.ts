import { createChainId } from '@invictus/core';
import { uniswap } from '@invictus/protocols';
import { sql } from 'kysely';
import { afterAll, describe, expect, inject, it } from 'vitest';
import type { RegisteredPool } from '../../src/engine/indexing/context.ts';
import { loadDeployments, registerCreated } from '../../src/engine/store/register.ts';
import { CHAIN_NO, createTestDatabase, type TestDatabase } from './database.ts';

const CHAIN = createChainId('eip155:4663');
const MANAGER = uniswap.deployments.find((entry) => entry.variant === 'v4')?.address.toLowerCase() ?? '';
const TOKEN = `0x${'22'.repeat(20)}`;
// Low bits 0xcc: called before and after a swap, and both may return a delta.
const HOOK = `0x${'00'.repeat(18)}00cc`;
const id = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;

const created = (n: number, hook?: string): RegisteredPool => ({
  pool: `${MANAGER}:${id(n)}`,
  info: {
    token0: { kind: 'native' },
    token1: { kind: 'address', value: TOKEN },
    feePpb: null,
    tickSpacing: 60,
    ...(hook === undefined ? {} : { hook }),
  },
  event: { emitter: MANAGER, pair: 'uniswap/v4', block: 7, timeMs: 1_000 } as RegisteredPool['event'],
});

describe('registering v4 pools from their Initialize events', () => {
  const databases: TestDatabase[] = [];
  afterAll(async () => {
    await Promise.all(databases.map((database) => database.close()));
  });

  it('registers a pool of the native asset under its own reference, and its hook, once however often', async () => {
    const database = await createTestDatabase(inject('databaseUrl'), []);
    databases.push(database);
    const deployments = await loadDeployments(database.indexer, CHAIN_NO);
    const pools = [created(1), created(2, HOOK)];

    expect(await registerCreated(database.indexer, CHAIN, CHAIN_NO, deployments, pools)).toEqual({
      registered: 2,
      refused: [],
    });
    const read = async () =>
      (
        await sql<{ pool_ref: string; native: boolean; token1: string; fee_kind: string; hook: string | null }>`
          SELECT encode(p.pool_ref, 'hex') AS pool_ref, t0.standard = 'native' AS native,
            encode(t1.address, 'hex') AS token1, p.fee_kind, encode(h.address, 'hex') AS hook
          FROM market.pools p JOIN asset.tokens t0 ON t0.token_id = p.token0_id
          JOIN asset.tokens t1 ON t1.token_id = p.token1_id LEFT JOIN dex.hooks h ON h.hook_id = p.hook_id
          ORDER BY p.pool_id`.execute(database.owner)
      ).rows;
    const stored = await read();
    expect(stored).toEqual([
      { pool_ref: id(1).slice(2), native: true, token1: TOKEN.slice(2), fee_kind: 'dynamic', hook: null },
      { pool_ref: id(2).slice(2), native: true, token1: TOKEN.slice(2), fee_kind: 'dynamic', hook: HOOK.slice(2) },
    ]);
    const natives = await sql`SELECT 1 FROM asset.tokens WHERE standard = 'native'`.execute(database.owner);
    expect(natives.rows).toHaveLength(1);

    // The same events again write nothing.
    expect(await registerCreated(database.indexer, CHAIN, CHAIN_NO, deployments, pools)).toEqual({
      registered: 0,
      refused: [],
    });
    expect(await read()).toEqual(stored);
    const hooks = await sql<{ permissions: number; returns_delta: boolean }>`
      SELECT permissions, returns_delta FROM dex.hooks`.execute(database.owner);
    expect(hooks.rows).toEqual([{ permissions: 0xcc, returns_delta: true }]);
  }, 120_000);

  it('registers a constant-product pool of the reserve family without a tick spacing, once however often', async () => {
    const database = await createTestDatabase(inject('databaseUrl'), []);
    databases.push(database);
    const factory = `0x${'f2'.repeat(20)}`;
    await sql`
      INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
        VALUES (1, 'v2', 'evm', 'reserve', 'contract', 'lp_token', 'mutable', 'in_reserves')`.execute(database.owner);
    await sql`
      INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source)
        VALUES (${CHAIN_NO}, 'evm', 3, 'uniswap-v2', 'test')`.execute(database.owner);
    await sql`
      INSERT INTO dex.contracts (deployment_id, role, vm, address)
        VALUES (3, 'factory', 'evm', decode(${factory.slice(2)}, 'hex'))`.execute(database.owner);
    const deployments = await loadDeployments(database.indexer, CHAIN_NO);
    const pair: RegisteredPool = {
      pool: `0x${'a3'.repeat(20)}`,
      info: {
        token0: { kind: 'address', value: `0x${'11'.repeat(20)}` },
        token1: { kind: 'address', value: TOKEN },
        feePpb: 3_000_000n,
        tickSpacing: null,
      },
      event: { emitter: factory, pair: 'uniswap/v2', block: 7, timeMs: 1_000 } as RegisteredPool['event'],
    };

    expect(await registerCreated(database.indexer, CHAIN, CHAIN_NO, deployments, [pair])).toEqual({
      registered: 1,
      refused: [],
    });
    const stored = await sql<{ family: string; tick_spacing: number | null; fee_ppb: string }>`
      SELECT family, tick_spacing, fee_ppb::text AS fee_ppb FROM market.pools WHERE deployment_id = 3`.execute(
      database.owner,
    );
    expect(stored.rows).toEqual([{ family: 'reserve', tick_spacing: null, fee_ppb: '3000000' }]);
    expect(await registerCreated(database.indexer, CHAIN, CHAIN_NO, deployments, [pair])).toEqual({
      registered: 0,
      refused: [],
    });
  }, 120_000);

  it('reports a pool of the native asset and its wrapper as unpairable instead of dropping it', async () => {
    const database = await createTestDatabase(inject('databaseUrl'), []);
    databases.push(database);
    const deployments = await loadDeployments(database.indexer, CHAIN_NO);
    // The token is the native asset's wrapper: both resolve to one pair member, and a pair needs two.
    await registerCreated(database.indexer, CHAIN, CHAIN_NO, deployments, [created(1)]);
    await sql`
      UPDATE asset.tokens SET equivalent_id = (SELECT token_id FROM asset.tokens WHERE standard = 'native'),
        equivalence = 'wrapper' WHERE address = decode(${TOKEN.slice(2)}, 'hex')`.execute(database.owner);

    const result = await registerCreated(database.indexer, CHAIN, CHAIN_NO, deployments, [created(3)]);
    expect(result).toEqual({ registered: 0, refused: [{ pool: created(3).pool, reason: 'same_pair_member' }] });
    const pools = await sql`SELECT 1 FROM market.pools`.execute(database.owner);
    expect(pools.rows).toHaveLength(1);
  }, 120_000);
});
