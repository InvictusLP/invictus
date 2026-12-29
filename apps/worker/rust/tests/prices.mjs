// Prices from stored pool states, written by a login that has the worker's grants and nothing more.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createTestDatabase } from '@invictus/db/tests';
import { seed } from './market.mjs';

export async function compare(urlOfCluster, binary, worker) {
  const db = await createTestDatabase(urlOfCluster);
  try {
    const url = new URL(db.url);
    const name = url.pathname.slice(1);
    if (!/^t_[0-9a-f]{32}$/.test(name) || !['127.0.0.1', 'localhost'].includes(url.hostname))
      throw new Error('expected isolated local database');
    const nonce = randomBytes(16).toString('hex');
    const pool = db.pool();
    await seed(pool);
    // 3 USDC, 4 the native coin, 5 its wrapper, 6 a memecoin, 7 USDT, 8 a token only a pool of unknown depth holds.
    await pool.query(`
      INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, equivalent_id, equivalence) VALUES
        (1, 'evm', 'erc20', decode(repeat('33', 20), 'hex'), 6, NULL, NULL),
        (1, 'evm', 'native', NULL, 18, NULL, NULL);
      INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, equivalent_id, equivalence) VALUES
        (1, 'evm', 'erc20', decode(repeat('55', 20), 'hex'), 18, 4, 'wrapper'),
        (1, 'evm', 'erc20', decode(repeat('66', 20), 'hex'), 18, NULL, NULL),
        (1, 'evm', 'erc20', decode(repeat('77', 20), 'hex'), 6, NULL, NULL),
        (1, 'evm', 'erc20', decode(repeat('88', 20), 'hex'), 18, NULL, NULL);
      INSERT INTO dex.protocols (slug, name) VALUES ('aerodrome', 'Aerodrome');
      INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
        VALUES (2, 'v2', 'evm', 'reserve', 'contract', 'lp_token', 'fixed', 'in_reserves');
      INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source) VALUES (1, 'evm', 2, 'main', 'test');
      INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
        SELECT 1, a, b, b, 'address_order', 'high', 1 FROM (VALUES (3, 4), (4, 6), (3, 6), (3, 7)) v (a, b);
      INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
          token1_id, fee_kind, fee_ppb, curve)
        SELECT 1, 2, 'reserve', 'contract', 2, decode(repeat(ref, 20), 'hex'), pair, t0, t1, 'fixed', 3000000, curve
        FROM (VALUES ('a1', 2, 5, 3, NULL), ('a2', 3, 6, 4, NULL), ('a3', 4, 6, 3, 'stable'), ('a4', 5, 3, 7, NULL))
          v (ref, pair, t0, t1, curve);
      -- 100 WETH for 200,000 USDC; 1,000,000,000 of the memecoin for 50 native; a stable-curve pool whose reserves are
      -- not its price; and 1,000,000 USDC for 1,000,000 USDT. Pool 1 has a price and no known holdings.
      INSERT INTO market.pool_state (pool_id, block_number, block_time, reserve0, reserve1, sqrt_price) VALUES
        (1, 90, to_timestamp(1900000000), NULL, NULL, 79228162514264337593543950336),
        (2, 10, to_timestamp(1800000000), 100e18, 200000e6, NULL),
        (3, 90, to_timestamp(1900000000), 1e27, 50e18, NULL),
        (4, 90, to_timestamp(1900000000), 1e18, 900000e6, NULL),
        (5, 90, to_timestamp(1900000000), 1000000e6, 1000000e6, NULL);
      UPDATE market.pools SET status='verified';
      UPDATE market.pool_state SET block_time=to_timestamp(1900000000) WHERE pool_id=2;
      CREATE ROLE price_fixture_worker LOGIN IN ROLE worker PASSWORD '${nonce}';
      ALTER ROLE price_fixture_worker SET invictus.test_instance = '${name}';
      REVOKE UPDATE ON system.outbox FROM worker;
      UPDATE worker_job.control SET owner = 'rust';
      -- What only a maintainer may do, for the test to call at its moment.
      CREATE FUNCTION public.fixture_step(step text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN
        IF step = 'anchors' THEN
          INSERT INTO asset.groups(slug,name,class,peg) VALUES ('usdc','USDC','stable','USD'),('usdt','USDT','stable','USD');
          UPDATE asset.tokens t SET issuance='canonical',group_id=g.group_id FROM asset.groups g
            WHERE (t.token_id=3 AND g.slug='usdc') OR (t.token_id=7 AND g.slug='usdt');
          INSERT INTO asset.anchors VALUES (3, 'stable', 1, 1), (7, 'stable', 2, 1);
        ELSIF step = 'observations' THEN
          INSERT INTO asset.usd_observations(token_id,observed_at,valid_until,price_usd,source,after_pool) SELECT id,to_timestamp(1900000000),to_timestamp(1900000300),1,'chainlink',0
            FROM (VALUES (3),(7)) v(id);
        ELSIF step = 'depeg' THEN
          INSERT INTO asset.usd_observations(token_id,observed_at,valid_until,price_usd,source,after_pool) VALUES (7,to_timestamp(1900000060),to_timestamp(1900000360),0.90,'chainlink',0);
          UPDATE market.pool_state SET reserve1 = 1100000e6, block_time = to_timestamp(1900000060) WHERE pool_id = 5;
          UPDATE market.pool_due SET window_at = NULL;
        END IF;
      END $$;
      GRANT USAGE ON SCHEMA public TO price_fixture_worker;
      GRANT EXECUTE ON FUNCTION public.fixture_step(text) TO price_fixture_worker;`);
    const offline = { ...process.env };
    for (const key of Object.keys(offline)) if (key.startsWith('RPC_')) delete offline[key];
    const result = spawnSync(binary, ['--ignored', '--nocapture'], {
      env: offline,
      input: JSON.stringify([name, Number(url.port), nonce]),
      stdio: ['pipe', 'inherit', 'inherit'],
      timeout: 30000,
    });
    if (result.status !== 0) throw new Error('price test failed');
    const supply = spawnSync(worker, ['--ignored', '--exact', 'intake::market::oracle::tests::directory'], {
      env: { ...offline, DIRECTORY_STEP: 'supply' },
      input: JSON.stringify([name, Number(url.port), nonce, 1900000065]),
      stdio: ['pipe', 'inherit', 'inherit'],
      timeout: 30000,
    });
    if (supply.status !== 0) throw new Error('supply test failed');
  } finally {
    await db.drop();
  }
}
