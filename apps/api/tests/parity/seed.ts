import type pg from 'pg';

const POOLS = 12;
/** The seed's stablecoin on Base. */
export const USDC = `0x${'aa'.repeat(20)}`;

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
    INSERT INTO market.pool_cards (pool_id, chain_no, protocol_id, variant_id, base_token_id, quote_token_id, fee_ppb,
        spacing, has_hook, price_usd, tvl_usd, fdv_usd, market_cap_usd, circulating_pct, liquidity, gaps, as_of,
        launchpad_id, tags, pool_created_at, token_created_at, sources)
      SELECT pool_id, 1, 1, 1, 3, 2, 500000, 60, false, 1.5 / pool_id,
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
}
