import { createHash } from 'node:crypto';
import { base58 } from '@invictus/protocols';
import type pg from 'pg';

const POOLS = 12;
/** The seed's stablecoin on Base. */
export const USDC = `0x${'aa'.repeat(20)}`;

/** The seed's Meteora pool on Solana: 32 bytes of `ef` in base58. */
export const DLMM = 'H9ceCyJSLGz9LdnJFPxbYDTKLxH6yC5yYXHpvqiBZd5x';

/** The seed's Solana pools whose own programs quote them: 32 bytes of `a4`, `a5` and `a6` in base58. */
export const [CPMM, DAMM, CLMM] = ['a4', 'a5', 'a6'].map((byte) => base58(Buffer.from(byte.repeat(32), 'hex'))) as [
  string,
  string,
  string,
];

/** The seed's accounts: one with rows in every private list, one with none, and the hash its session is kept under. */
export const [FULL, EMPTY] = ['1', '2'].map((n) => `0190a0b0-0000-7000-8000-00000000000${n}`) as [string, string];
/** A third account, whose rows no other may see; some of them break the contract. */
export const OTHER = '0190a0b0-0000-7000-8000-000000000101';
export const tokenHash = (token: string): string => createHash('sha256').update(token).digest('hex');

/** The start of a half minute of pool 7 that holds more swaps than a page of seconds may read. */
export const DENSE = Math.floor(Date.now() / 60_000) * 60 - 600;

/**
 * Rows that reach each branch of the market reads: missing figures, ties, a zero base of a change, a token without
 * decimals, a reviewed and an unreviewed supply, stale and disputed prices, a checker without an answer, a hooked pool,
 * a pool younger than its windows and a Solana pool.
 */
export async function seed(owner: pg.Pool): Promise<void> {
  await owner.query(`
    INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms, enabled)
      VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000, true),
             (2, 'eip155:1', 'ethereum', 'evm', 'Ethereum', 1, 64, 20000, true),
             (3, 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'solana', 'svm', 'Solana', 1, 64, 20000, true),
             (4, 'eip155:10', 'optimism', 'evm', 'Optimism', 1, 64, 20000, false);
    INSERT INTO asset.groups (slug, name, class) VALUES ('usdc', 'USD Coin', 'stable');
    INSERT INTO asset.launchpads (slug, name) VALUES ('pump', 'Pump');
    INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name, trust_tier, group_id, logo_url) VALUES
      (1, 'evm', 'native', NULL, 18, 'ETH', 'Ether', 'trusted', NULL, repeat('0a', 32)),
      (1, 'evm', 'erc20', decode(repeat('aa', 20), 'hex'), 6, 'USDC', 'USD Coin', 'trusted', 1, 'https://a.test/x.png'),
      (1, 'evm', 'erc20', decode(repeat('bb', 20), 'hex'), 18, 'ZED', 'Zed 100%', 'trusted', NULL, NULL),
      (1, 'evm', 'erc20', decode(repeat('cc', 20), 'hex'), 18, 'SCAM', 'Scam Coin', 'unknown', NULL, NULL),
      (1, 'evm', 'erc20', decode(repeat('ee', 20), 'hex'), NULL, 'AAA', 'No decimals', 'trusted', NULL, NULL),
      (2, 'evm', 'erc20', decode(repeat('dd', 20), 'hex'), 18, 'OTHER', 'Other chain', 'trusted', NULL, NULL),
      (3, 'svm', 'spl', decode(repeat('ab', 32), 'hex'), 6, 'SOLTOK', 'Sol token', 'trusted', NULL, NULL),
      (3, 'svm', 'spl', decode(repeat('cd', 32), 'hex'), 9, 'WSOL', 'Wrapped SOL', 'trusted', NULL, NULL);
    INSERT INTO asset.prices (token_id, price_usd, state, reason, observed_at) VALUES
      (1, 3500.50, 'exact', NULL, now()), (2, 1, 'stale', NULL, now()),
      (3, 0.00001234, 'exact', NULL, now() - interval '1 day'), (6, 2, 'disputed', NULL, now());
    INSERT INTO asset.risks (token_id, source, verdict, buy_tax_bps, sell_tax_bps, findings, checked_at) VALUES
      (3, 'goplus', 'warn', 150, NULL,
        '{"checks":[{"check":"honeypot","risk":"none"},{"check":"mintable","risk":"caution"},{"check":"made-up","risk":"danger"}],"holders":120,"topHoldersPercent":"45.5"}', now()),
      (3, 'honeypot', 'blocked', 5, 1000, '{"checks":[{"check":"mintable","risk":"danger"}]}', now() - interval '30 days'),
      (4, 'goplus', 'unknown', NULL, NULL, '{"checks":[],"unavailable":"no answer"}', now()),
      (4, 'mystery', 'ok', NULL, NULL, '{"checks":[{"check":"honeypot","risk":"none"}]}', now()),
      (2, 'goplus', 'ok', NULL, 0, '{"checks":[{"check":"honeypot","risk":"none"}],"holders":3,"topHoldersPercent":"45.5%"}', now());
    INSERT INTO asset.fiat_rates (currency, rate, observed_at) VALUES
      ('EUR', 0.9200, now()), ('IDR', 16250.5, now() - interval '1 day');
    INSERT INTO network.heads (chain_no, swap_gas_usd, updated_at) VALUES (1, 0.0123, now()), (3, 0.0001, now() - interval '1 hour');
    INSERT INTO network.rpc_health (chain_no, provider, name, latency_ms, checked_at)
      VALUES (1, 'alchemy', 'Alchemy', 42, now()), (1, 'drpc', 'dRPC', NULL, now());
    INSERT INTO content.announcements (release_version, published_at) VALUES ('0.1.0', now() - interval '1 hour');
    INSERT INTO content.announcement_slides (announcement_id, seq, title, body)
      SELECT id, 0, 'Welcome', 'INVICTUS is live.' FROM content.announcements;
    INSERT INTO content.banners (level, message, starts_at) VALUES
      ('info', 'Scheduled maintenance on Friday.', now() - interval '1 day'),
      ('warning', 'Not started yet.', now() + interval '1 day'),
      ('critical', '${'x'.repeat(250)}', now() - interval '1 day');

    INSERT INTO dex.protocols (slug, name) VALUES ('uniswap', 'Uniswap'), ('meteora', 'Meteora');
    INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
      VALUES (1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable'),
             (2, 'dlmm', 'svm', 'bin', 'account', 'account', 'dynamic', 'claimable');
    INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source)
      VALUES (1, 'evm', 1, 'base', 'test'), (3, 'svm', 2, 'solana', 'test');
    INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
      VALUES (1, 2, 3, 2, 'address_order', 'high', 1), (3, 7, 8, 8, 'address_order', 'high', 1),
             (1, 3, 5, 3, 'address_order', 'high', 1);
    INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
        token1_id, fee_kind, fee_ppb, tick_spacing, created_on_chain_at)
      SELECT 1, 1, 'tick', 'contract', 1, decode(lpad(to_hex(i), 40, '0'), 'hex'), 1, 2, 3, 'fixed', 500000, 60,
             now() - i * i * interval '20 minutes'
      FROM generate_series(1, ${POOLS}) i;
    UPDATE market.pools SET created_block = 1 WHERE pool_id IN (1, 2);
    UPDATE market.pools SET tick_spacing = 1, fee_ppb = 100000 WHERE pool_id = 2;
    INSERT INTO market.pool_cards (pool_id, chain_no, protocol_id, variant_id, base_token_id, quote_token_id, fee_ppb,
        spacing, has_hook, price_usd, tvl_usd, fdv_usd, market_cap_usd, circulating_pct, liquidity, gaps, as_of,
        launchpad_id, tags, pool_created_at, token_created_at, sources)
      SELECT pool_id, 1, 1, 1, 3, 2, fee_ppb, tick_spacing, false, 1.5 / pool_id,
             CASE WHEN pool_id = ${POOLS} THEN NULL ELSE (pool_id % 3) * 100 END, pool_id * 1000.10, pool_id * 10, 12.5,
             'active',
             CASE WHEN pool_id = ${POOLS} THEN '{"tvl_usd": "no liquidity data"}'::jsonb ELSE '{}' END,
             now() - pool_id * interval '2 minutes', CASE WHEN pool_id = 2 THEN 1 END,
             CASE WHEN pool_id = 2 THEN '{new,rwa}'::text[] ELSE '{}' END,
             created_on_chain_at, CASE WHEN pool_id > 3 THEN created_on_chain_at - interval '1 day' END,
             CASE WHEN pool_id <= 3 THEN '{"exclusions": "v1", "figures": {"fdv_usd": {"source": "geckoterminal", "observedAt": 5}}}'::jsonb
                  WHEN pool_id = 4 THEN '{"figures": {"fdv_usd": {"source": "", "observedAt": 5}}}'::jsonb
                  ELSE '{}' END
      FROM market.pools;
    INSERT INTO market.pool_windows (pool_id, timeframe, chain_no, volume_usd, volume_prev_usd, fees_usd, fees_prev_usd,
        tvl_usd, tvl_prev_usd, fee_apr, fee_apr_prev, price_change_pct, trend, swaps, buys, net_flow_usd, volatility_pct,
        active_tvl_usd, traders_low, traders_high, block_number, as_of)
      SELECT pool_id, frame, 1, pool_id * 10, pool_id - 1, pool_id * 0.03, 0.07, 100, 300, 7.25, NULL, -1.5,
             CASE WHEN pool_id % 2 = 0 THEN array_fill(1.250::numeric, ARRAY[24]) END,
             pool_id * 4, CASE WHEN pool_id <> 5 THEN pool_id END, -12.5, 3.75, 50, pool_id, pool_id + 2, 1, now()
      FROM market.pools, unnest(ARRAY['5m', '1h', '1d']) frame WHERE pool_id <= ${POOLS - 2};

    INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
        token1_id, fee_kind, fee_ppb, bin_step, tick_spacing) VALUES
      (3, 2, 'bin', 'account', 2, decode(repeat('ef', 32), 'hex'), 2, 7, 8, 'dynamic', NULL, 25, NULL),
      (1, 1, 'tick', 'contract', 1, decode(repeat('99', 20), 'hex'), 3, 3, 5, 'fixed', 3000000, NULL, 60);
    INSERT INTO market.pool_cards (pool_id, chain_no, protocol_id, variant_id, base_token_id, quote_token_id, fee_ppb,
        spacing, has_hook, price_usd, tvl_usd, liquidity, gaps, as_of, tags) VALUES
      (${POOLS + 1}, 3, 2, 2, 7, 8, NULL, 25, false, 0.5, 100, 'active', '{}', now() - interval '1 hour', '{dynamic-fee}'),
      (${POOLS + 2}, 1, 1, 1, 3, 5, 3000000, 60, false, 1, 100, 'active', '{}', now(), '{}');
    INSERT INTO market.directory_counts (chain_no, tab, total, facets, as_of) VALUES
      (1, 'all', ${POOLS + 1}, '{"protocols": {"uniswap": ${POOLS + 1}, "gone": 4}, "variants": {"v3": ${POOLS}, "v2": 1, "dlmm": 0}, "launchpads": {"pump": 1, "gone": 2}, "tags": {"new": 1}, "hooked": 0}', now()),
      (3, 'all', 1, '{"protocols": {"meteora": 1}}', now());
  `);
  await seedPools(owner);
  await seedQuotes(owner);
  await seedAccounts(owner);
  await seedOperations(owner);
  await seedPortfolio(owner);
}

/**
 * What the pages of one pool read: state and distribution of each family, days, candles, coverage, swaps, checks and
 * flags. Pools 1 to 10 are tick pools whose base is token1; the reserve pools come after the hooked list's.
 */
async function seedPools(owner: pg.Pool): Promise<void> {
  const [reserve, empty, bare] = [POOLS + 3, POOLS + 5, POOLS + 6];
  const root = (2n ** 96n * 3n) / 2n;
  await owner.query(`
    INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
      VALUES (1, 'v2', 'evm', 'reserve', 'contract', 'lp_token', 'fixed', 'in_reserves');
    INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source) VALUES (1, 'evm', 3, 'base', 'test');
    INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
        token1_id, fee_kind, fee_ppb, curve)
      SELECT 1, 3, 'reserve', 'contract', 3, decode(repeat(ref, 20), 'hex'), 1, 2, 3, 'fixed', 3000000, curve
      FROM (VALUES (1, 'd1', NULL), (2, 'd2', 'stable'), (3, 'd3', NULL), (4, 'd4', NULL)) p (i, ref, curve)
      ORDER BY i;
    INSERT INTO market.pool_cards (pool_id, chain_no, protocol_id, variant_id, base_token_id, quote_token_id, fee_ppb,
        has_hook, price_usd, tvl_usd, circulating_pct, liquidity, gaps, as_of, tags, sources)
      SELECT pool_id, 1, 1, 3, 2, 3, 3000000, false, 1, 50, 10, CASE WHEN pool_id = ${empty} THEN 'none' ELSE 'active' END,
             '{}', now(), '{}', '{"exclusions": "v1"}'
      FROM market.pools WHERE family = 'reserve' AND pool_id <> ${bare};

    INSERT INTO market.pool_state (pool_id, block_number, block_time, reserve0, reserve1, sqrt_price, tick, active_bin_id)
      VALUES
        (1, 9, now(), 5000000, 7000000000000000000, ${root}, 8109, NULL),
        (2, 9, now() - interval '1 hour', 1, NULL, 1461446703485210103287273052203988822378723970341, 887271, NULL),
        (3, 9, now(), NULL, NULL, ${root}, 8109, NULL),
        (4, 9, now(), NULL, NULL, 79228162514264337593543950336, 0, NULL),
        (5, 9, now(), NULL, NULL, NULL, NULL, NULL),
        (${POOLS + 1}, 9, now(), 10, 20, NULL, NULL, 5),
        (${POOLS + 2}, 9, now(), 10, 20, ${root}, 8109, NULL),
        (${reserve}, 9, now(), 1234567890, 987654321987654321000, NULL, NULL, NULL),
        (${POOLS + 4}, 9, now(), 10, 20, NULL, NULL, NULL),
        (${empty}, 9, now(), 0, 20, NULL, NULL, NULL);
    INSERT INTO market.pool_depth (pool_id, grid, block_number, points, state, reason) VALUES
      (1, 'ticks', 9, '[{"tick": -887220, "net": "1000000000000"}, {"tick": 7980, "net": "123456789012345678"},
        {"tick": 8040, "net": "5"}, {"tick": 8100, "net": "99999999999999999999"}, {"tick": 8160, "net": "-99999999999999999999"},
        {"tick": 9000, "net": "-123456789012345683"}, {"tick": 887220, "net": "-1000000000000"}]', 'exact', NULL),
      (2, 'ticks', 9, '[{"tick": -887272, "net": "100123457789012345682"},
        {"tick": 887272, "net": "-100123457789012345682"}]', 'exact', NULL),
      (3, 'ticks', 9, '[]', 'unavailable', 'too-many-points'),
      (4, 'ticks', 9, '[{"tick": 60, "net": "5"}, {"tick": -60, "net": "-5"}]', 'exact', NULL),
      (${POOLS + 1}, 'bins', 9, '[{"bin": -3, "x": "0", "y": "18446744073709551615"}, {"bin": 5, "x": "70", "y": "80"},
        {"bin": 60, "x": "5000000", "y": "0"}]', 'exact', NULL);

    INSERT INTO market.pool_days (pool_id, day, volume_usd, fees_usd)
      SELECT 1, date_trunc('day', now(), 'UTC') - i * interval '1 day', CASE WHEN i <> 3 THEN i * 1.5 END, i * 0.0125
      FROM unnest(ARRAY[0, 1, 2, 3, 7, 29, 30, 45]) i;
    UPDATE market.pool_windows SET tvl_usd = 0 WHERE pool_id = 2 AND timeframe = '1d';
    UPDATE market.pool_windows SET tvl_usd = NULL, fee_apr = NULL WHERE pool_id = 3 AND timeframe = '1d';

    INSERT INTO market.pool_risks (pool_id, source, locked_liquidity_pct, findings, checked_at, observed_at) VALUES
      (1, 'goplus', 42.5, '{}', now(), now() - interval '20 days'),
      (2, 'goplus', 10, '{"transient": true}', now(), NULL),
      (3, 'mystery', 10, '{}', now(), NULL),
      (4, 'rugcheck', 0, '{}', now(), NULL);
    INSERT INTO console.maintainers (name, login) VALUES ('Parity', 'parity@invictus.test');
    INSERT INTO asset.supply_reviews (token_id, evidence, set_by) SELECT 3, 'test', id FROM console.maintainers;
    UPDATE asset.prices SET total_supply = 1000000, circulating_supply = 900000, supply_source = 'erc20_total_supply', review_id = 1 WHERE token_id = 3;
    INSERT INTO asset.supply_snapshots (token_id, observed_at, valid_until, block_number, total_supply, method)
      VALUES (3, now() - interval '3 hours', now() + interval '9 hours', 1, 1000000, 'erc20_total_supply');
    INSERT INTO execution.action_flags (deployment_id, action, enabled, cycle_ref, set_by)
      SELECT 1, action, action <> 'swap', 'test', id FROM console.maintainers, unnest(ARRAY['deposit', 'swap']) action;

    -- Minutes of a pool priced by token0 and of one priced by token1, with gaps, a gap in the coverage and no USD price.
    INSERT INTO market.candles_ltf (pool_id, resolution, bucket, basis, coverage, open, high, low, close, volume0, volume1,
        volume_usd, token0_open_usd, token0_high_usd, token0_low_usd, token0_close_usd, token1_open_usd, token1_high_usd,
        token1_low_usd, token1_close_usd, usd_coverage, trades)
      SELECT pool_id, '1m', date_trunc('minute', now()) - i * interval '1 minute', 'swap',
             CASE WHEN i % 5 = 0 THEN 'partial' ELSE 'complete' END, 3 + i, 4 + i, CASE WHEN i = 6 THEN 0 ELSE 0.7 END, 3.3, 5, 6,
             CASE WHEN i % 4 <> 0 THEN i * 1.123456789012345678901 END,
             usd, usd * 2, usd / 3, usd * 1.5, usd * 7, usd * 8, usd * 6, usd * 7.5,
             CASE WHEN usd IS NULL THEN 'none' WHEN i % 7 = 0 THEN 'partial' ELSE 'complete' END, i + 1
      FROM (SELECT i, pool_id, CASE WHEN i % 3 <> 0 THEN 0.5 + i END AS usd
            FROM generate_series(0, 40) i, unnest(ARRAY[1, ${reserve}]) pool_id WHERE i NOT IN (4, 20, 21)) c;
    INSERT INTO market.candles_htf (pool_id, resolution, bucket, basis, coverage, open, high, low, close, volume0, volume1,
        volume_usd, token0_open_usd, token0_high_usd, token0_low_usd, token0_close_usd, token1_open_usd, token1_high_usd,
        token1_low_usd, token1_close_usd, usd_coverage, trades)
      SELECT pool_id, '1h', date_trunc('hour', now(), 'UTC') - i * interval '1 hour',
             CASE WHEN i % 9 = 0 THEN 'provider' ELSE 'swap' END, CASE WHEN i = 13 THEN 'partial' ELSE 'complete' END,
             3 + i, 4 + i, 2.5 - i * 0.01, 3.3 + i, CASE WHEN i % 9 <> 0 THEN 5 END, CASE WHEN i % 9 <> 0 THEN 6 END,
             CASE WHEN i % 11 <> 0 THEN i * 1.5 END, usd, usd * 2, usd / 3, usd * 1.5, usd * 7, usd * 8, usd * 6, usd * 7.5,
             CASE WHEN usd IS NULL THEN 'none' WHEN i % 7 = 0 THEN 'partial' ELSE 'complete' END,
             CASE WHEN i % 9 <> 0 THEN i + 1 END
      FROM (SELECT i, pool_id, CASE WHEN i % 5 <> 0 THEN 0.5 + i END AS usd
            FROM generate_series(0, 60) i, unnest(ARRAY[1, ${reserve}]) pool_id WHERE i % 6 <> 1) c;
    INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis, source) VALUES
      (1, '1m', now() - interval '35 minutes', date_trunc('minute', now()) - interval '20 minutes', 'swap', 'history'),
      (1, '1m', date_trunc('minute', now()) - interval '20 minutes', date_trunc('minute', now()) - interval '10 minutes', 'swap', 'indexer'),
      (1, '1m', date_trunc('minute', now()) - interval '8 minutes', now(), 'swap', 'indexer'),
      (1, '1m', now() - interval '3 hours', now() - interval '2 hours', 'provider', 'provider'),
      (${reserve}, '1m', now() - interval '1 hour', now(), 'swap', 'indexer'),
      (1, '1h', date_trunc('hour', now(), 'UTC') - interval '50 hours', date_trunc('hour', now(), 'UTC') - interval '9 hours', 'swap', 'indexer'),
      (1, '1h', date_trunc('hour', now(), 'UTC') - interval '6 hours', now(), 'swap', 'indexer'),
      (6, '1m', now() - interval '40 days', now() - interval '39 days', 'swap', 'indexer');
    INSERT INTO market.swaps (chain_no, block_time, block_hash, tx_hash, event_ordinal, block_number, tx_index, event_index,
        pool_id, amount0, amount1, sqrt_price, tick, decoder_rev)
      SELECT 1, now() - i * interval '7.3 seconds' - interval '30 seconds', decode(repeat('01', 32), 'hex'),
             decode(lpad(to_hex(i), 64, '0'), 'hex'), 0, 1000 - i, 0, 0, 1, i - 50, 50 - i,
             CASE WHEN i % 17 <> 0 THEN ${root} + (i * 7919 % 101) * 10::numeric ^ 26 END, 8109, 1
      FROM generate_series(1, 200) i;
    INSERT INTO market.swaps (chain_no, block_time, block_hash, tx_hash, event_ordinal, block_number, tx_index, event_index,
        pool_id, amount0, amount1, sqrt_price, tick, decoder_rev)
      SELECT 1, to_timestamp(${DENSE} + i % 30), decode(repeat('02', 32), 'hex'), decode(lpad(to_hex(i), 64, '0'), 'hex'), 0,
             i, 0, 0, 7, 1, -1, ${root} + i, 8109, 1
      FROM generate_series(0, 50001) i;
    INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis, source)
      VALUES (7, '1m', to_timestamp(${DENSE} - 600), to_timestamp(${DENSE} + 60), 'swap', 'indexer');
  `);
}

/**
 * What a range estimate and a swap quote read: fees, categories and liquidity, a pool of each Solana program and swaps
 * that go back past the window. Pool 8 is replayed whole; 1 lacks a liquidity, 7 holds too many swaps, 9 has a start only.
 */
async function seedQuotes(owner: pg.Pool): Promise<void> {
  const root = (2n ** 96n * 3n) / 2n;
  const token = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
  const cpmm = {
    status: 0,
    openTime: '10',
    token0Program: token,
    token1Program: token,
    creatorFeeRate: '3000',
    enableCreatorFee: true,
    creatorFeeOn: 1,
  };
  const damm = {
    sqrtMinPrice: '4295048016',
    sqrtMaxPrice: '79226673521066979257578248091',
    activationPoint: '9',
    activationType: 0,
    poolStatus: 0,
    tokenAFlag: 0,
    tokenBFlag: 0,
    collectFeeMode: 1,
    feeVersion: 1,
    dynamicFee: false,
    numberOfPeriod: 0,
    protocolFeePercent: 20,
  };
  const clmm = { status: 0, openTime: '10', feeOn: 0, hasDynamicFee: false, tickSpacing: 10 };
  const doc = (value: unknown) => `'${JSON.stringify(value)}'::jsonb`;
  const solana = POOLS + 7;
  await owner.query(`
    UPDATE asset.tokens SET fee_category = CASE token_id WHEN 2 THEN 'pegged' WHEN 3 THEN 'mid' ELSE 'low' END,
      fee_category_at = now() WHERE token_id IN (2, 3, 7);
    INSERT INTO asset.prices (token_id, price_usd, state, reason, observed_at) VALUES (8, 150.25, 'exact', NULL, now());
    UPDATE market.pool_state s SET fee_ppb = p.fee_ppb, liquidity = 100123457789012345682
      FROM market.pools p WHERE p.pool_id = s.pool_id AND s.pool_id IN (1, 2, 3, 4);
    UPDATE market.pool_state SET fee_ppb = 3000000 WHERE pool_id BETWEEN ${POOLS + 3} AND ${POOLS + 5};
    UPDATE market.pool_state SET fee_ppb = 500 WHERE pool_id = 5;

    INSERT INTO dex.protocols (slug, name) VALUES ('raydium', 'Raydium');
    INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue) VALUES
      (3, 'cpmm', 'svm', 'reserve', 'account', 'lp_token', 'fixed', 'in_reserves'),
      (2, 'damm-v2', 'svm', 'reserve', 'account', 'nft', 'fixed', 'claimable'),
      (3, 'clmm', 'svm', 'tick', 'account', 'nft', 'fixed', 'claimable');
    INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source)
      SELECT 3, 'svm', variant_id, 'solana', 'test' FROM dex.variants WHERE variant_id IN (4, 5, 6);
    INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
        token1_id, fee_kind, fee_ppb, tick_spacing)
      SELECT 3, v.variant_id, v.family, 'account', d.deployment_id, decode(repeat(ref, 32), 'hex'), 2, 7, 8, 'fixed',
             2500000, CASE WHEN v.family = 'tick' THEN 10 END
      FROM (VALUES (4, 'a4'), (5, 'a5'), (6, 'a6')) p (variant, ref)
      JOIN dex.variants v ON v.variant_id = p.variant JOIN dex.deployments d ON d.variant_id = v.variant_id
      ORDER BY p.variant;
    INSERT INTO market.pool_cards (pool_id, chain_no, protocol_id, variant_id, base_token_id, quote_token_id, fee_ppb,
        spacing, has_hook, price_usd, tvl_usd, liquidity, gaps, as_of, tags)
      SELECT p.pool_id, 3, v.protocol_id, v.variant_id, 7, 8, 2500000, p.tick_spacing, false, 1, 100, 'active', '{}', now(), '{}'
      FROM market.pools p JOIN dex.variants v USING (variant_id) WHERE p.pool_id >= ${solana};
    INSERT INTO market.pool_state (pool_id, block_number, block_time, reserve0, reserve1, sqrt_price, tick, liquidity,
        fee_ppb, extra) VALUES
      (${solana}, 9, now(), 604650213815, 175042549503913, NULL, NULL, NULL, 2500000, ${doc(cpmm)}),
      (${solana + 1}, 9, now(), 5, 5, ${1462447299644076375n << 32n}, NULL, 5521452189216159956757507061128, 1200000, ${doc(damm)}),
      (${solana + 2}, 9, now(), 5, 5, ${2n ** 96n}, 0, 1000000000000, 400000, ${doc(clmm)});
    INSERT INTO market.pool_depth (pool_id, grid, block_number, points, state) VALUES
      (${solana + 2}, 'ticks', 9, '[{"tick": -600, "net": "900000000000"}, {"tick": -30, "net": "100000000000"},
        {"tick": 50, "net": "-100000000000"}, {"tick": 600, "net": "-900000000000"}]', 'exact');

    INSERT INTO market.swaps (chain_no, block_time, block_hash, tx_hash, event_ordinal, block_number, tx_index, event_index,
        pool_id, amount0, amount1, sqrt_price, tick, liquidity, fee_ppb, decoder_rev)
      SELECT 1, now() - i * interval '2 hours', decode(repeat('03', 32), 'hex'), decode(lpad(to_hex(i), 64, '0'), 'hex'),
             0, 1000 - i, 0, 0, 8, CASE WHEN i % 2 = 0 THEN 1 ELSE -1 END * (i * 7919 % 101 + 1) * ${10n ** 15n}::numeric,
             CASE WHEN i % 2 = 0 THEN -2 ELSE 2 END * (i * 7919 % 101 + 1) * ${10n ** 15n}::numeric,
             ${root} + (i * 7919 % 101 - 50) * ${10n ** 26n}::numeric, 8109 + (i * 7919 % 101 - 50) * 17, ${10n ** 18n}::numeric + i,
             CASE WHEN i % 3 = 0 THEN 700000 END, 1
      FROM generate_series(1, 70) i;
    INSERT INTO market.swaps (chain_no, block_time, block_hash, tx_hash, event_ordinal, block_number, tx_index, event_index,
        pool_id, amount0, amount1, sqrt_price, tick, liquidity, decoder_rev)
      SELECT 1, now() - interval '40 days', decode(repeat('04', 32), 'hex'), decode(lpad(to_hex(pool_id), 64, '0'), 'hex'),
             0, 1, 0, 0, pool_id, 1, -1, ${root}, 8109, 5, 1
      FROM unnest(ARRAY[1, 7, 9]) pool_id;
  `);
}

/**
 * What an account's own pages read. Every private table also holds rows of another account, so an answer that forgot
 * whose it is would show them.
 */
async function seedAccounts(owner: pg.Pool): Promise<void> {
  const long = `/${'a'.repeat(400)}`;
  await owner.query(`
    INSERT INTO users.principals (id, username, username_set_at, referral_code, code_set_at, public_id, created_at) VALUES
      ('${FULL}', 'lp_maxi', now() - interval '3 days', 'LPmaxi', now() - interval '90 days', '00000001', now() - interval '99 days'),
      ('${EMPTY}', NULL, NULL, NULL, NULL, '00000002', now());
    INSERT INTO users.principals (id, username, username_set_at, referral_code, code_set_at, public_id)
      SELECT ('0190a0b0-0000-7000-8000-0000000001' || lpad(i::text, 2, '0'))::uuid, CASE WHEN i = 1 THEN 'taken_one' END,
             CASE WHEN i = 1 THEN now() END, CASE WHEN i = 1 THEN 'TakenCode' END, CASE WHEN i = 1 THEN now() END,
             lpad(to_hex(i + 16), 8, '0')
      FROM generate_series(1, 60) i;
    INSERT INTO users.reserved_handles (name, kind) VALUES ('parity_user', 'username'), ('paritycode', 'code'), ('parityboth', 'both');

    INSERT INTO users.sessions (principal_id, public_id, token_hash, device, region, created_at, last_active_at, revoked_at) VALUES
      ('${FULL}', 'session-current', decode('${tokenHash('full')}', 'hex'), 'Firefox on Linux', 'Bandung', now() - interval '1 day', now(), NULL),
      ('${FULL}', 'session-other', sha256('b'), NULL, NULL, now() - interval '2 days', now() - interval '1 hour', NULL),
      ('${FULL}', 'session-third', sha256('c'), 'Phone', NULL, now() - interval '2 days', now() - interval '2 hours', NULL),
      ('${FULL}', 'session-idle', sha256('d'), 'Idle', NULL, now() - interval '9 days', now() - interval '8 days', NULL),
      ('${FULL}', 'session-aged', sha256('e'), 'Aged', NULL, now() - interval '31 days', now(), NULL),
      ('${FULL}', 'session-revoked', sha256('f'), 'Revoked', NULL, now(), now(), now()),
      ('${EMPTY}', 'session-empty', decode('${tokenHash('empty')}', 'hex'), 'Mine alone', NULL, now(), now(), NULL);

    INSERT INTO alert.notifications (principal_id, public_id, kind, title, subject, href, created_at, read_at)
      SELECT '${FULL}', 'notice-' || lpad(i::text, 4, '0'), 'info', 'Notice ' || i,
             CASE WHEN i % 3 = 0 THEN 'pool:base:uniswap' || i WHEN i % 3 = 1 THEN 'token:x' END,
             (ARRAY[NULL, '/pools/base?tab=1#x', '//evil.test', '/\\evil.test', 'https://evil.test', '/a/../b', '/é b', '${long}',
                    '/.//evil.test'])[1 + i % 9],
             now() - i * interval '1 minute', CASE WHEN i % 4 = 0 THEN now() END
      FROM generate_series(1, 23) i;
    INSERT INTO alert.notifications (principal_id, public_id, kind, title)
      SELECT '0190a0b0-0000-7000-8000-000000000101', 'someone-else', 'info', 'Not yours';

    INSERT INTO reward.totals (principal_id, points_trading, points_referral, points_quests) VALUES ('${EMPTY}', 5, 6, 7);
    INSERT INTO reward.referrals (referred_id, referrer_id, kind, attached_at, points, earned_usd)
      SELECT ('0190a0b0-0000-7000-8000-0000000001' || lpad(i::text, 2, '0'))::uuid, '${FULL}',
             CASE WHEN i % 2 = 0 THEN 'direct' ELSE 'indirect' END, now() - i * interval '1 hour', i * 1.75, i * 0.0100
      FROM generate_series(1, 53) i;
    INSERT INTO reward.referrals (referred_id, referrer_id, kind) VALUES ('${FULL}', '0190a0b0-0000-7000-8000-000000000160', 'direct');

    INSERT INTO wallet.wallets (id, principal_id, vm, address, kind, origin, privy_wallet_id, label, created_at) VALUES
      ('0190a0b0-0000-7000-8000-0000000000a1', '${FULL}', 'evm', decode(repeat('a1', 20), 'hex'), 'embedded', 'created', 'privy-1', 'Main', now() - interval '2 days'),
      ('0190a0b0-0000-7000-8000-0000000000a2', '${FULL}', 'svm', decode(repeat('a2', 32), 'hex'), 'linked', 'linked', NULL, NULL, now() - interval '1 day'),
      ('0190a0b0-0000-7000-8000-0000000000a3', '0190a0b0-0000-7000-8000-000000000101', 'evm', decode(repeat('a3', 20), 'hex'), 'linked', 'linked', NULL, NULL, now());
    INSERT INTO reward.claims (principal_id, public_id, kind, chain_no, value_usd, token_id, amount, recipient_wallet_id, status, tx_hash, requested_at, paid_at)
      SELECT '${FULL}', 'claim-' || lpad(i::text, 4, '0'), 'cashback', CASE WHEN i % 2 = 0 THEN 1 ELSE 3 END, i * 1.50, 2, i,
             CASE WHEN i % 2 = 0 THEN '0190a0b0-0000-7000-8000-0000000000a1'::uuid ELSE '0190a0b0-0000-7000-8000-0000000000a2' END,
             (ARRAY['queued', 'pending', 'paid', 'unknown'])[1 + i % 4],
             CASE WHEN i % 4 > 1 THEN decode(repeat('5c', CASE WHEN i % 2 = 0 THEN 32 ELSE 64 END), 'hex') END,
             now() - i * interval '1 day', CASE WHEN i % 4 = 2 THEN now() END
      FROM generate_series(1, 52) i;
    INSERT INTO reward.claims (principal_id, public_id, kind, chain_no, value_usd, token_id, amount, recipient_wallet_id, status)
      VALUES ('0190a0b0-0000-7000-8000-000000000101', 'not-your-claim', 'referral', 1, 9, 2, 9, '0190a0b0-0000-7000-8000-0000000000a3', 'queued');
  `);
}

/** The ranking, stored on its own: before it there is a refusal to compare. The older snapshot is never shown. */
export async function seedRanking(owner: pg.Pool): Promise<void> {
  await owner.query(`
    INSERT INTO reward.leaderboard_snapshots (id, taken_at) VALUES
      ('0190a0b0-0000-7000-8000-0000000000b1', now() - interval '1 day'), ('0190a0b0-0000-7000-8000-0000000000b2', now());
    INSERT INTO reward.leaderboard_entries (snapshot_id, rank, principal_id, public_id, tier, points_trading, points_referral, points_total)
      SELECT '0190a0b0-0000-7000-8000-0000000000b2', i, p.id, p.public_id, 1 + i % 5, 9000 - i, i * 1.5, 9000 + i * 0.5
      FROM (SELECT id, public_id, row_number() OVER (ORDER BY id DESC) AS i FROM users.principals WHERE id <> '${EMPTY}') p;
    INSERT INTO reward.leaderboard_entries (snapshot_id, rank, principal_id, public_id, tier, points_trading, points_referral, points_total)
      VALUES ('0190a0b0-0000-7000-8000-0000000000b1', 1, '${EMPTY}', '00000002', 9, 1, 1, 2);
  `);
}

/** A review as the api stores one, with a field the contract does not name. */
const review = () => {
  const token = { chain: 'base', address: null, symbol: 'ETH', name: 'Ether', logo: null, decimals: 18 };
  const at = Math.floor(Date.now() / 1000);
  const usd = { status: 'exact', value: '1.25', observedAt: at };
  const none = { status: 'unavailable', reason: 'no price yet' };
  return {
    ...{ hash: 'ab'.repeat(32), builtAt: at, expiresAt: at + 60, signer: 'embedded', private: true, internal: 'x' },
    ...{ stepUpRequired: true, mfaRequired: false, walletBusy: { operationId: 'operation-0001', extra: 1 } },
    transactions: [
      {
        ...{ index: 0, step: 'approve', chain: 'base' },
        signingPayload: { format: 'evm-call', to: `0x${'Ab'.repeat(20)}`, data: '0x095ea7b3', value: '0' },
        decoded: [{ label: 'Approve', token, units: '5', to: `0x${'cd'.repeat(20)}` }],
      },
      {
        index: 1,
        step: 'swap',
        chain: 'solana',
        signingPayload: { format: 'solana-message', message: 'AQI=' },
        decoded: [],
      },
      { index: 2, step: 'mint', chain: 'base', decoded: [{ label: '', token: null, units: null, to: null }] },
    ],
    pays: [{ token, units: '5', valueUsd: usd }],
    receives: [{ token, units: '6', valueUsd: { ...usd, status: 'provisional', source: 'one' } }],
    minimum: [
      {
        ...{ token, units: '4' },
        valueUsd: {
          status: 'disputed',
          observedAt: at,
          values: [
            { value: '1', source: 'a' },
            { value: '2', source: 'b' },
          ],
        },
      },
    ],
    approvals: [{ token, spender: `0x${'cd'.repeat(20)}`, units: '5', via: 'permit2' }],
    bounds: { slippagePercent: '0.5', priceImpactPercent: none, maxLossPercent: '1' },
    fees: Object.fromEntries(
      ['networkUsd', 'platformFeeUsd', 'swapFeeUsd', 'rentUsd', 'tipUsd', 'discountUsd'].map((name) => [name, usd]),
    ),
    blocks: [{ code: 'paused', reason: 'The chain is paused' }],
    acknowledgements: [{ id: 'unverified', text: 'This token is not verified' }],
    ...{ warnings: ['Thin pool'], dustNote: null },
  };
};

const OPERATION = '0190a0b0-0000-7000-8000-0000000003';
const operation = (n: number): string => `${OPERATION}${String(n).padStart(2, '0')}`;

/** What an account asked for, holds, may be spent of it, is told about and chose. */
async function seedOperations(owner: pg.Pool): Promise<void> {
  const stored = JSON.stringify(review());
  const condition = JSON.stringify({ thresholdPercent: '5', windowSeconds: 3600 });
  const quiet = { from: '22:00', to: '06:30', timeZone: 'Asia/Jakarta' };
  const delivery = JSON.stringify({
    channels: ['inbox', 'telegram'],
    cooldownSeconds: 60,
    quietHours: quiet,
    digest: 'off',
    old: 1,
  });
  const plain = JSON.stringify({ channels: ['inbox'], cooldownSeconds: 0, quietHours: null, digest: 'daily' });
  const chosen = {
    ...{ slippagePercent: '1.5', maxGasUsd: null, deadlineSeconds: 300, gone: 1, gasReserve: { base: '5' } },
    ...{ explorers: { base: 'blockscout' }, pairInversions: { 'a/b': true } },
  };
  await owner.query(
    `
    INSERT INTO wallet.wallets (id, principal_id, vm, address, kind, origin, label, created_at, removed_at) VALUES
      ('0190a0b0-0000-7000-8000-0000000000a4', '${FULL}', 'evm', decode(repeat('a4', 20), 'hex'), 'linked', 'linked', NULL, now(), NULL),
      ('0190a0b0-0000-7000-8000-0000000000a5', '${FULL}', 'evm', decode(repeat('a5', 20), 'hex'), 'imported', 'imported', 'Imported', now(), NULL),
      ('0190a0b0-0000-7000-8000-0000000000a6', '${FULL}', 'evm', decode(repeat('a6', 20), 'hex'), 'watch', NULL, 'Watched', now(), NULL),
      ('0190a0b0-0000-7000-8000-0000000000a7', '${FULL}', 'evm', decode(repeat('a7', 20), 'hex'), 'linked', 'linked', 'Removed', now(), now()),
      ('0190a0b0-0000-7000-8000-0000000000a8', '${OTHER}', 'svm', decode(repeat('a8', 32), 'hex'), 'linked', 'linked', 'Not-yours', now(), NULL);

    INSERT INTO execution.operations (id, public_id, principal_id, wallet_id, kind, chain_no, status, summary, request, review, error, created_at, updated_at)
      SELECT ('${OPERATION}' || lpad(i::text, 2, '0'))::uuid, 'operation-' || lpad(i::text, 4, '0'), '${FULL}',
        CASE WHEN i % 5 = 0 THEN '0190a0b0-0000-7000-8000-0000000000a2'::uuid ELSE '0190a0b0-0000-7000-8000-0000000000a1' END,
        (ARRAY['zap', 'swap', 'close'])[1 + i % 3], CASE WHEN i = 7 THEN NULL WHEN i % 5 = 0 THEN 3 ELSE 1 END,
        (ARRAY['review', 'submitted', 'pending', 'confirmed', 'finalized', 'failed', 'dropped', 'expired', 'abandoned'])[1 + i % 9],
        'Operation ' || i, '{}', CASE WHEN i < 18 THEN $1::jsonb END,
        CASE WHEN i % 9 = 5 THEN jsonb_build_object('code', 'reverted', 'message', repeat('é', 301), 'raw', 1)
             WHEN i % 9 = 6 THEN '{"message": "no code"}'::jsonb WHEN i % 9 = 7 THEN '{"code": "late"}'::jsonb END,
        now() - (i / 2) * interval '1 hour', now() - i * interval '1 minute'
      FROM generate_series(1, 23) i;
    INSERT INTO execution.operation_subjects (operation_id, principal_id, kind, ref)
      SELECT ('${OPERATION}' || lpad(i::text, 2, '0'))::uuid, '${FULL}', s.kind, s.ref
      FROM generate_series(1, 23) i, (VALUES (0, 'pool', 'base/uni_swap'), (1, 'position', 'base/uni_swap:7'),
        (2, 'position', 'base/uniXswap:7'), (2, 'wallet', 'evm:0xabc'), (0, 'token', 'base:0x1')) s (n, kind, ref)
      WHERE i % 3 = s.n;
    INSERT INTO execution.steps (id, principal_id, operation_id, seq, idx, chain_no, kind, status, call)
      SELECT ('0190a0b0-0000-7000-8000-000000004' || lpad((i * 10 + n)::text, 3, '0'))::uuid, '${FULL}',
        ('${OPERATION}' || lpad(i::text, 2, '0'))::uuid, n, n, CASE WHEN i % 5 = 0 THEN 3 ELSE 1 END,
        (ARRAY['approve', 'swap', 'mint'])[1 + n], (ARRAY['done', 'pending', 'waiting'])[1 + n], '{}'
      FROM generate_series(1, 20) i, generate_series(0, 2) n;
    INSERT INTO execution.attempts (id, principal_id, step_id, chain_no, format, cause, sign_by, signed_bytes, tx_hash, private, outcome,
        included_block, first_sent_at, replaces_id)
      SELECT ('0190a0b0-0000-7000-8000-00000005' || k || lpad((i * 10 + n)::text, 3, '0'))::uuid, '${FULL}',
        ('0190a0b0-0000-7000-8000-000000004' || lpad((i * 10 + n)::text, 3, '0'))::uuid, CASE WHEN i % 5 = 0 THEN 3 ELSE 1 END,
        CASE WHEN i % 5 = 0 THEN 'solana-tx' ELSE 'evm-tx' END, CASE WHEN k = 0 THEN 'first' ELSE 'speed-up' END, now(),
        convert_to(i || ':' || n || ':' || k, 'UTF8'),
        CASE WHEN i % 5 = 0 THEN sha512(convert_to(i || ':' || n || ':' || k, 'UTF8')) ELSE sha256(convert_to(i || ':' || n || ':' || k, 'UTF8')) END,
        true, CASE WHEN n = 0 THEN 'included' END, CASE WHEN n = 0 THEN 9000000000000 + i END, now() - (10 - k) * interval '1 minute',
        CASE WHEN k = 1 THEN ('0190a0b0-0000-7000-8000-000000050' || lpad((i * 10 + n)::text, 3, '0'))::uuid END
      FROM generate_series(1, 20) i, generate_series(0, 1) n, generate_series(0, 1) k ORDER BY k;
    `.replace('$1::jsonb', `'${stored}'::jsonb`),
  );
  await owner.query(`
    INSERT INTO execution.operations (id, public_id, principal_id, wallet_id, kind, chain_no, status, summary, request, review, created_at) VALUES
      ('${operation(90)}', 'not-your-order', '${OTHER}', '0190a0b0-0000-7000-8000-0000000000a3', 'limit-order', 1, 'pending', 'Not yours', '{}', NULL, now()),
      ('${operation(91)}', 'not-your-review', '${OTHER}', '0190a0b0-0000-7000-8000-0000000000a3', 'swap', 1, 'review', 'Not yours', '{}',
        '${stored}'::jsonb - 'hash', now() - interval '1 day'),
      ('${operation(92)}', 'not-your-swap', '${OTHER}', '0190a0b0-0000-7000-8000-0000000000a3', 'swap', 1, 'expired', 'Not yours', '{}',
        '{}', now() - interval '2 days');

    INSERT INTO portfolio.balances (wallet_id, token_id, principal_id, amount, block_number, observed_at)
      SELECT ('0190a0b0-0000-7000-8000-0000000000' || w)::uuid, t, p::uuid, a::numeric, 1, now() - age::interval FROM (VALUES
        ('a1', 1, '${FULL}', '1234567890123456789', '1 minute'), ('a1', 2, '${FULL}', '2500000', '0'), ('a1', 3, '${FULL}', '7', '0'),
        ('a1', 4, '${FULL}', '99', '0'), ('a1', 5, '${FULL}', '99', '0'),
        ('a2', 8, '${FULL}', '3333333333', '2 days'), ('a2', 7, '${FULL}', '0', '0'),
        ('a4', 6, '${FULL}', '1000000000000000000', '0'), ('a4', 1, '${FULL}', '1', '0'), ('a7', 1, '${FULL}', '5', '0'),
        ('a3', 1, '${OTHER}', '500000000000000000', '0'), ('a3', 3, '${OTHER}', '123456789012345678901234', '0'),
        ('a8', 8, '${OTHER}', '1234567', '0')) b (w, t, p, a, age);
    INSERT INTO execution.reservations (principal_id, operation_id, wallet_id, token_id, amount, released_at) VALUES
      ('${FULL}', '${operation(1)}', '0190a0b0-0000-7000-8000-0000000000a1', 1, 34567890123456789, NULL),
      ('${FULL}', '${operation(2)}', '0190a0b0-0000-7000-8000-0000000000a1', 1, 1, NULL),
      ('${FULL}', '${operation(2)}', '0190a0b0-0000-7000-8000-0000000000a1', 1, 500, now()),
      ('${FULL}', '${operation(2)}', '0190a0b0-0000-7000-8000-0000000000a1', 2, 9999999999, NULL);
    INSERT INTO portfolio.approvals (wallet_id, token_id, spender, principal_id, via, amount, expires_at, block_number, observed_at)
      SELECT ('0190a0b0-0000-7000-8000-0000000000' || w)::uuid, t, decode(repeat(s, CASE WHEN w = 'a2' THEN 32 ELSE 20 END), 'hex'),
        p::uuid, via, a, now() + ends::interval, 1, now() FROM (VALUES
        ('a1', 2, 'f1', '${FULL}', 'direct', 2::numeric ^ 255, NULL), ('a1', 2, 'f2', '${FULL}', 'direct', 57896044618658097711785492504343953926634992332820282019728792003956564819967, NULL),
        ('a1', 3, 'f1', '${FULL}', 'permit2', 730750818665451459101842416358141509827966271488, '1 day'), ('a1', 3, 'f2', '${FULL}', 'permit2', 5, '1 day'),
        ('a1', 3, 'f3', '${FULL}', 'permit2', 5, '-1 day'), ('a1', 3, 'f4', '${FULL}', 'direct', 0, NULL), ('a1', 5, 'f1', '${FULL}', 'direct', 9, NULL),
        ('a1', 6, 'f1', '${FULL}', 'direct', 9, NULL), ('a1', 1, 'f5', '${FULL}', 'direct', 100000000000000000, NULL),
        ('a2', 8, 'f1', '${FULL}', 'spl-delegate', 9223372036854775808, NULL), ('a2', 8, 'f2', '${FULL}', 'spl-delegate', 5, NULL),
        ('a3', 1, 'f1', '${OTHER}', 'direct', 5, NULL)) v (w, t, s, p, via, a, ends);

    INSERT INTO alert.rules (principal_id, public_id, kind, subject, condition, delivery, schema_version, enabled, muted_until, last_fired_at, revision, deleted_at)
      SELECT '${FULL}', 'rule-' || lpad(i::text, 4, '0'), CASE WHEN i % 3 = 0 THEN 'new-login' ELSE 'price-move' END,
        CASE WHEN i % 3 = 1 THEN 'pool:base/uni_swap:x' WHEN i % 3 = 2 THEN 'token:base:0x1' END,
        CASE WHEN i % 3 = 0 THEN '{}'::jsonb ELSE '${condition}'::jsonb END, CASE WHEN i % 2 = 0 THEN '${delivery}'::jsonb ELSE '${plain}'::jsonb END,
        1, i % 4 <> 0, CASE WHEN i % 5 = 0 THEN now() + interval '1 day' END, CASE WHEN i % 5 = 1 THEN now() END, i, CASE WHEN i = 9 THEN now() END
      FROM generate_series(1, 12) i;
    INSERT INTO alert.rules (principal_id, public_id, kind, condition, schema_version) VALUES ('${OTHER}', 'not-your-rule', 'new-login', '{}', 1);
    INSERT INTO settings.preferences (principal_id, data, schema_version, revision) VALUES
      ('${FULL}', '${JSON.stringify(chosen)}', 1, 7), ('${OTHER}', '{"deadlineSeconds": 45}', 1, 1);
    INSERT INTO users.identities (principal_id, provider, subject, linked_at, unlinked_at) VALUES
      ('${FULL}', 'google', 'google-subject', now() - interval '3 days', NULL),
      ('${FULL}', 'wallet', '0x${'ab'.repeat(50)}', now() - interval '2 days', NULL),
      ('${FULL}', 'telegram', 'hmac', now() - interval '1 day', now()), ('${OTHER}', 'google', 'not-yours', now(), NULL);
    INSERT INTO users.consents (principal_id, kind, text_version, given_at, withdrawn_at) VALUES
      ('${FULL}', 'terms', '2026-01', now() - interval '2 days', now()), ('${FULL}', 'terms', '2026-01', now(), NULL),
      ('${FULL}', 'risk', '2026-01', now(), now()), ('${FULL}', 'automation', '1', now(), NULL),
      ('${OTHER}', 'risk', '2026-01', now(), NULL);
  `);
}

/**
 * Positions in tick pools whose base is either token, one in a pool that cannot be named, valued, stale and unvalued,
 * inside, at and outside their range; closed ones over the period, one of them unvalued; and the rollup of their days.
 */
async function seedPortfolio(owner: pg.Pool): Promise<void> {
  const candles = Array.from({ length: 4 }, (_, i) => ({
    ...{
      at: Math.floor(Date.now() / 3_600_000) * 3600 - (30 - i) * 3600,
      open: '1',
      high: '2.5',
      low: '0.5',
      close: `1.${i}`,
    },
  }));
  const unnamed = "(SELECT pool_id FROM market.pools WHERE pool_ref = decode(repeat('99', 20), 'hex'))";
  const clmm = "(SELECT pool_id FROM market.pools WHERE pool_ref = decode(repeat('a6', 32), 'hex'))";
  const id = (kind: number, i: string) =>
    `('0190a0b0-0000-7000-8000-00000006${kind}' || lpad((${i})::text, 3, '0'))::uuid`;
  await owner.query(`
    INSERT INTO market.positions (chain_no, variant_id, position_model, pool_id, position_ref, owner, range_lower, range_upper,
        liquidity, status, closed_at, block_number)
      SELECT p.chain_no, p.variant_id, 'nft', p.pool_id,
        CASE WHEN p.chain_no = 3 THEN sha256(convert_to(i::text, 'UTF8')) ELSE decode(lpad(to_hex(i * 77), CASE WHEN i < 4 THEN 2 ELSE 4 END, '0'), 'hex') END,
        decode(repeat('a1', CASE WHEN p.chain_no = 3 THEN 32 ELSE 20 END), 'hex'), -400000 - i * 60, -380000 + i * 60, 1000 + i,
        CASE WHEN i = 7 OR i > 9 THEN 'closed' ELSE 'open' END, CASE WHEN i = 7 OR i > 9 THEN now() END, 1
      FROM generate_series(1, 60) i
      JOIN market.pools p ON p.pool_id = CASE WHEN i % 10 = 7 THEN ${unnamed} WHEN i % 10 = 8 THEN ${clmm} ELSE 1 + i % 3 END
      ORDER BY i;
    UPDATE market.pool_cards SET base_token_id = quote_token_id, quote_token_id = base_token_id WHERE pool_id = 3;

    INSERT INTO portfolio.holdings (id, principal_id, wallet_id, position_id, status, opened_at, capital_usd)
      SELECT ${id(0, 'i')}, CASE WHEN i = 9 THEN '${OTHER}' ELSE '${FULL}' END::uuid,
        CASE WHEN i = 9 THEN '0190a0b0-0000-7000-8000-0000000000a3' WHEN i = 8 THEN '0190a0b0-0000-7000-8000-0000000000a2'
             WHEN i % 2 = 0 THEN '0190a0b0-0000-7000-8000-0000000000a4' ELSE '0190a0b0-0000-7000-8000-0000000000a1' END::uuid,
        i, 'open', now() - i * interval '1 day', (ARRAY[100, 100, 250.5, 0, NULL, NULL, 90, 70, 60])[i]
      FROM generate_series(1, 9) i WHERE i <> 7;
    UPDATE market.positions p SET owner = w.address
      FROM portfolio.holdings h JOIN wallet.wallets w ON w.id = h.wallet_id
      WHERE h.position_id = p.position_id AND h.status = 'open' AND w.vm = 'evm';
    INSERT INTO portfolio.valuations (holding_id, principal_id, amount0, amount1, pool_tick, in_range, value_usd, value_state, block_number, as_of)
      SELECT ${id(0, 'i')}, CASE WHEN i = 9 THEN '${OTHER}' ELSE '${FULL}' END::uuid, i * 1000, i, tick, tick < -379000,
        CASE WHEN i <> 3 THEN i * 33.3333333 END, CASE WHEN i = 3 THEN 'unavailable' WHEN i = 2 THEN 'stale' ELSE 'exact' END, 1,
        now() - CASE WHEN i = 4 THEN interval '1 day' ELSE i * interval '1 second' END
      FROM unnest(ARRAY[-390000, -399900, -390000, -381000, -300000, -390000, -390000, -390000, -390000]) WITH ORDINALITY v (tick, i)
      WHERE i <> 7;

    INSERT INTO portfolio.holdings (id, principal_id, wallet_id, position_id, status, opened_at, closed_at, capital_usd, exit_usd, fees_usd,
        realized_usd, gas_usd, net_usd, partial)
      SELECT ${id(1, 'i')}, CASE WHEN i = 60 THEN '${OTHER}' ELSE '${FULL}' END::uuid,
        CASE WHEN i = 60 THEN '0190a0b0-0000-7000-8000-0000000000a3' ELSE '0190a0b0-0000-7000-8000-0000000000a1' END::uuid, i, 'closed',
        now() - (i + 5) * interval '12 hours', now() - (i - 10) * interval '11 hours', i * 10, i * 10.5, i * 0.333333333, i - 30,
        0.01, CASE WHEN i % 10 <> 1 THEN i - 30.01 END, i % 10 = 2
      FROM generate_series(10, 60) i;
    INSERT INTO portfolio.replays (holding_id, principal_id, prices, lead, candles, pnl_usd, range_low, range_high, as_of) VALUES
      (${id(1, '11')}, '${FULL}', '{1,2.5,3}', 1, '${JSON.stringify({ candles })}', '{1,NULL,-3.5,4}', 0.5, 2, now()),
      (${id(1, '12')}, '${FULL}', '{1,2}', 0, '{"candles": [{"at": 1}]}', '{1,2}', 1, 2, now()),
      (${id(1, '14')}, '${FULL}', '{1,2}', 0, '${JSON.stringify({ candles })}', '{1,2}', 1, 2, now()),
      (${id(1, '18')}, '${FULL}', '{1,2}', 0, '${JSON.stringify({ candles })}', '{1,2,3,4}', 1, 2, now()),
      (${id(1, '60')}, '${OTHER}', '{1,2}', 0, '${JSON.stringify({ candles })}', '{1,2,3,4}', 1, 2, now());
    INSERT INTO portfolio.ledger (principal_id, holding_id, kind, token_id, amount, value_usd, value_state, chain_no, occurred_at)
      SELECT '${FULL}', ${id(1, '11')}, (ARRAY['add', 'claim', 'remove'])[1 + i % 3], 2, i, CASE WHEN i % 5 <> 0 THEN -i * 1.5 END,
        CASE WHEN i % 5 = 0 THEN 'unavailable' WHEN i % 7 = 0 THEN 'stale' ELSE 'exact' END, 1, to_timestamp(${candles[0]?.at}) + (i - 6) * interval '7 minutes'
      FROM generate_series(1, 80) i;

    INSERT INTO portfolio.days (principal_id, chain_no, day, realized_usd, profit_usd, loss_usd, fees_usd, volume_usd, closed, partial)
      SELECT '${FULL}', NULLIF(c, 0), (now() AT TIME ZONE 'UTC')::date - i, CASE WHEN c = 0 AND i = 9 THEN NULL ELSE (i % 7) * 1.255 - 3 END,
        i, -i, i * 0.1, CASE WHEN c = 1 AND i = 20 THEN NULL ELSE i * 1000 END, i % 4, c = 0 AND i = 3
      FROM generate_series(0, 200) i, unnest(ARRAY[0, 1]) c WHERE i % 11 <> 5;
    INSERT INTO portfolio.days (principal_id, chain_no, day, realized_usd, closed) VALUES
      ('${FULL}', 3, (now() AT TIME ZONE 'UTC')::date, 5, 1), ('${OTHER}', NULL, (now() AT TIME ZONE 'UTC')::date, 777, 1);
    INSERT INTO portfolio.totals (principal_id, chain_no, realized_usd, partial, as_of) VALUES
      ('${FULL}', NULL, 1234.5, false, now() - interval '5 minutes'), ('${FULL}', 1, 99, true, now()), ('${OTHER}', NULL, 777, false, now());
  `);
}
