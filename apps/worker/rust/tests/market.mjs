export async function seed(pool) {
  await pool.query(`
      INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms, enabled)
        VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000, true);
      INSERT INTO dex.protocols (slug, name) VALUES ('uniswap', 'Uniswap');
      INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
        VALUES (1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
      INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source) VALUES (1, 'evm', 1, 'base', 'test');
      INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name) VALUES
        (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex'), 18, 'AAA', 'A'),
        (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'), 6, 'BBB', 'B');
      INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
        VALUES (1, 1, 2, 2, 'address_order', 'high', 1);
      INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
          token1_id, fee_kind, fee_ppb, tick_spacing)
        VALUES (1, 1, 'tick', 'contract', 1, decode(lpad('1', 40, '0'), 'hex'), 1, 1, 2, 'fixed', 500000, 60);
      INSERT INTO network.heads (chain_no, latest_block, safe_block, finalized_block, latest_time)
        VALUES (1, 1000, 1000, 1000, to_timestamp(1794009700));
      INSERT INTO network.checkpoints (chain_no, dataset, scope, cursor_block) VALUES (1, 'swaps', '', 1000);`);
}
