import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { poolOfTopic } from '../../src/live/topic.ts';

let database: TestDatabase;
let owner: pg.Pool;
let reader: pg.Pool;
const topic = (key: string) => `pool/base/uniswap/v3/base/0x${key}`;
const one = '0000000000000000000000000000000000000001';

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = new pg.Pool({ connectionString: database.url, max: 2 });
  reader = new pg.Pool({ connectionString: database.url, max: 2, options: '-c role=api' });
  await owner.query(`
    INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms, enabled)
      VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000, true);
    INSERT INTO dex.protocols (slug, name) VALUES ('uniswap', 'Uniswap');
    INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
      VALUES (1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
    INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source) VALUES (1, 'evm', 1, 'base', 'test');
    INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name) VALUES
      (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex'), 18, 'AAA', 'Token A'),
      (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'), 6, 'BBB', 'Token B');
    INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals) VALUES
      (1, 'evm', 'erc20', decode(repeat('33', 20), 'hex'), 18);
    INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
      VALUES (1, 1, 2, 2, 'address_order', 'high', 1), (1, 1, 3, 3, 'address_order', 'high', 1);
    INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
        token1_id, fee_kind, fee_ppb, tick_spacing)
      VALUES (1, 1, 'tick', 'contract', 1, decode(repeat('00', 19) || '01', 'hex'), 1, 1, 2, 'fixed', 500000, 60),
             (1, 1, 'tick', 'contract', 1, decode(repeat('00', 19) || '02', 'hex'), 2, 1, 3, 'fixed', 500000, 60);
    INSERT INTO market.pool_cards (pool_id, chain_no, protocol_id, variant_id, base_token_id, quote_token_id, fee_ppb,
        spacing, has_hook, liquidity, as_of)
      VALUES (1, 1, 1, 1, 1, 2, 500000, 60, false, 'active', now()),
             (2, 1, 1, 1, 1, 3, 500000, 60, false, 'active', now());
  `);
});

afterAll(async () => {
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

describe('poolOfTopic', () => {
  it('names the pool with its orientation and decimals, and nothing for a pool that is not stored', async () => {
    expect(await poolOfTopic(reader, topic(one), 18)).toEqual({
      poolId: '1',
      baseIsToken0: true,
      decimals0: 18,
      decimals1: 6,
      places: 18,
    });
    expect(await poolOfTopic(reader, topic('0000000000000000000000000000000000000009'), 18)).toBeUndefined();
    expect(await poolOfTopic(reader, 'pool/nowhere', 18)).toBeUndefined();
  });

  it('reads the base as token1 when the card says so', async () => {
    await owner.query('UPDATE market.pool_cards SET base_token_id = 2, quote_token_id = 1 WHERE pool_id = 1');
    expect(await poolOfTopic(reader, topic(one), 4)).toMatchObject({ baseIsToken0: false, places: 4 });
  });
});
