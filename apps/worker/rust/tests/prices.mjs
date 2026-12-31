// Prices from stored pool states, written by a login that has the worker's grants and nothing more.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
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
    await pool.query("UPDATE network.heads SET latest_time=now()-interval '1 minute' WHERE chain_no=1");
    const supply = spawnSync(worker, ['--ignored', '--exact', 'intake::market::oracle::tests::directory'], {
      env: { ...offline, DIRECTORY_STEP: 'supply' },
      input: JSON.stringify([name, Number(url.port), nonce, 1900000065]),
      stdio: ['pipe', 'inherit', 'inherit'],
      timeout: 30000,
    });
    if (supply.status !== 0) throw new Error('supply test failed');
    const writer = db.pool({ max: 1, options: '-c role=worker' });
    const cards = readFileSync(new URL('../src/intake/market/cards.sql', import.meta.url), 'utf8');
    const sample = readFileSync(new URL('../src/intake/market/supply.sql', import.meta.url), 'utf8');
    const quote = '1.123456789012345678901234567890123456';
    const at = Math.floor(Date.now() / 1000);
    const project = async () => {
      await writer.query(cards, [[5]]);
      return (
        await pool.query(
          `SELECT fdv_usd::text,market_cap_usd,circulating_pct,sources,gaps FROM market.pool_cards WHERE pool_id=5`,
        )
      ).rows[0];
    };
    await pool.query(`
      INSERT INTO console.maintainers (name,login) VALUES ('Check','check@invictus.test');
      INSERT INTO asset.supply_reviews(token_id,evidence,set_by) SELECT 3,'fixture',id FROM console.maintainers;
      UPDATE asset.prices SET review_id=1,circulating_supply=900000 WHERE token_id=3;
      UPDATE market.pool_cards SET market_cap_usd=9,circulating_pct=90,sources='{"exclusions":"v1"}' WHERE pool_id=5;
      UPDATE asset.supply_due SET observed_at=now()-interval '1 day',valid_until=now()-interval '12 hours' WHERE token_id=3;
      UPDATE network.heads SET latest_block=100,safe_block=94,finalized_block=94,latest_time=now() WHERE chain_no=1`);
    const store = async (block, time) => {
      const { rows } = await pool.query('SELECT revision FROM asset.supply_due WHERE token_id=3');
      const page = [{ id: 3, revision: rows[0].revision, amount: '12345678901235', method: 'erc20_total_supply' }];
      await writer.query(sample, [JSON.stringify(page), block, 21600, 43200, time]);
    };
    for (const [block, time] of [
      [92, at - 30],
      [93, at - 43201],
      [94, at + 3600],
      [101, at - 20],
    ]) {
      await store(block, time);
      const due = (
        await pool.query('SELECT block_number,valid_until<=now() expired FROM asset.supply_due WHERE token_id=3')
      ).rows[0];
      assert.deepEqual(due, { block_number: '92', expired: true });
    }
    await store(95, at - 2);
    const held = (
      await pool.query(`SELECT p.review_id,p.circulating_supply,q.block_number,
      extract(epoch FROM q.observed_at)::int sampled,extract(epoch FROM q.valid_until)::int expires
      FROM asset.prices p JOIN asset.supply_due q USING(token_id) WHERE p.token_id=3`)
    ).rows[0];
    assert.deepEqual(held, {
      review_id: null,
      circulating_supply: null,
      block_number: '95',
      sampled: at - 2,
      expires: at - 2 + 43200,
    });
    // An indexed Solana head trails the finalized slot it is compared with, and a slot can be stored only once.
    await pool.query(`
      INSERT INTO network.chains (chain_no,caip2,slug,vm,name,confirmations,reorg_window,sign_window_ms,blockhash_margin_slots,enabled)
        VALUES (9,'solana:fixture','solana','svm','Solana',1,64,20000,20,true);
      INSERT INTO network.heads (chain_no,latest_block,safe_block,finalized_block,latest_time)
        VALUES (9,500,500,500,now()-interval '1 hour');
      INSERT INTO asset.tokens (token_id,chain_no,vm,standard,address,decimals) OVERRIDING SYSTEM VALUE
        VALUES (900,9,'svm','spl',decode(repeat('33',32),'hex'),6);
      INSERT INTO asset.prices (token_id,observed_at,price_usd,state) VALUES (900,now(),1,'exact');
      INSERT INTO asset.supply_due (token_id,chain_no,next_at) VALUES (900,9,now()+interval '7 days')
        ON CONFLICT (token_id) DO UPDATE SET next_at=excluded.next_at`);
    const slot = async (amount, block, time) => {
      const { rows } = await pool.query('SELECT revision FROM asset.supply_due WHERE token_id=900');
      const page = [{ id: 900, revision: rows[0].revision, amount, method: 'spl_mint_supply' }];
      await writer.query(sample, [JSON.stringify(page), block, 21600, 43200, time]);
      return (
        await pool.query(`SELECT p.total_supply::text amount,q.block_number,extract(epoch FROM q.next_at)::int next
          FROM asset.prices p JOIN asset.supply_due q USING(token_id) WHERE token_id=900`)
      ).rows[0];
    };
    // Older than the interval: due again before it expires at `at + 13200`, and not at once.
    const late = await slot('6', 800, at - 30000);
    assert.equal(late.amount, '6');
    assert.ok(late.next > at + 3600 && late.next < at + 13200);
    // The next sample falls due by its own age, whatever retry the claim had set.
    const kept = { amount: '7', block_number: '900', next: at - 10 + 21600 };
    assert.deepEqual(await slot('7', 900, at - 10), kept);
    assert.deepEqual(await slot('8', 900, at - 5), kept);
    const fresh = await project();
    assert.equal(fresh.market_cap_usd, null);
    assert.equal(fresh.circulating_pct, null);
    assert.ok(!('exclusions' in fresh.sources));
    assert.equal(fresh.sources.price_at, 1900000070);
    assert.equal(fresh.sources.supply_until, held.expires);
    await pool.query('UPDATE asset.tokens SET decimals=36 WHERE token_id=3');
    await pool.query('UPDATE asset.prices SET total_supply=1e43::numeric+1,price_usd=$1 WHERE token_id=3', [quote]);
    assert.equal((await project()).fdv_usd, '11234567.890123456789012345678901234560000001');
    await pool.query('UPDATE asset.prices SET total_supply=1e77::numeric,price_usd=1e41::numeric WHERE token_id=3');
    const wide = await project();
    assert.equal(wide.fdv_usd, null);
    assert.ok(wide.gaps.fdv_usd);
    await pool.query('UPDATE asset.prices SET total_supply=0 WHERE token_id=3');
    assert.equal((await project()).fdv_usd, '0');
    // Sampling supply says nothing about the age of the other figures on the card.
    const stamp = async () =>
      (await pool.query('SELECT extract(epoch FROM as_of)::text as_of FROM market.pool_cards WHERE pool_id=5')).rows[0];
    const before = await stamp();
    await pool.query(`UPDATE asset.supply_due SET observed_at='2090-01-01',valid_until='2090-01-02' WHERE token_id=3`);
    await project();
    assert.deepEqual(await stamp(), before);
  } finally {
    await db.drop();
  }
}
