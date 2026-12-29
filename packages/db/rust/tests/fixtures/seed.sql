INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
  VALUES (1, 'eip155:1', 'chain-one', 'evm', 'Chain One', 1, 1, 1000);
INSERT INTO dex.protocols (slug, name) VALUES ('test', 'Test');
INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
  VALUES (1, 'test', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source)
  VALUES (1, 'evm', 1, 'first', 'test');
INSERT INTO asset.tokens (chain_no, vm, standard, address)
  VALUES (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex')), (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'));
INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
  VALUES (1, 1, 2, 2, 'address_order', 'high', 1);
INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id,
  token0_id, token1_id, fee_kind, fee_ppb, tick_spacing)
  SELECT 1, 1, 'tick', 'contract', 1, decode(repeat(lpad(n::text, 2, '0'), 20), 'hex'), 1, 1, 2, 'fixed',
    3000000, 60 FROM generate_series(1, 4) AS n;
UPDATE network.chains SET enabled=true WHERE chain_no=1;
