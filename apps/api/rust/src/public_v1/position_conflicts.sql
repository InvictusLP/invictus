WITH visible AS (
  SELECT position_id FROM portfolio.holdings WHERE status = 'open'
  UNION
  SELECT pos.position_id
  FROM wallet.wallets w JOIN market.positions pos ON pos.owner = w.address AND pos.status = 'open'
  WHERE w.vm = 'evm' AND w.removed_at IS NULL AND pos.liquidity IS DISTINCT FROM 0
), expected AS MATERIALIZED (
  SELECT pos.position_id, ltrim(encode(pos.position_ref, 'hex'), '0') AS ref, pos.chain_no, p.deployment_id, m.address AS manager,
    pos.status = 'open' AND w.removed_at IS NULL AND w.vm = 'evm' AND w.address = pos.owner
    AND va.in_range = (pos.range_lower <= va.pool_tick AND va.pool_tick < pos.range_upper)
    AND pos.liquidity IS NOT NULL AND ch.enabled
    AND c.chain_no = p.chain_no AND c.variant_id = v.variant_id AND c.protocol_id = pr.protocol_id
    AND (c.base_token_id, c.quote_token_id) IN ((p.token0_id, p.token1_id), (p.token1_id, p.token0_id))
    AND t0.decimals IS NOT NULL AND t0.symbol <> '' AND t0.name <> ''
    AND t1.decimals IS NOT NULL AND t1.symbol <> '' AND t1.name <> '' AS consistent
  FROM visible
  JOIN market.positions pos USING (position_id)
  JOIN market.pools p ON p.pool_id = pos.pool_id
  JOIN network.chains ch ON ch.chain_no = p.chain_no
  JOIN dex.deployments d ON d.deployment_id = p.deployment_id
  JOIN dex.variants v ON v.variant_id = p.variant_id
  JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id
  JOIN asset.tokens t0 ON t0.token_id = p.token0_id
  JOIN asset.tokens t1 ON t1.token_id = p.token1_id
  LEFT JOIN dex.contracts m ON m.deployment_id = p.deployment_id AND m.role = 'position_manager'
  LEFT JOIN market.pool_cards c ON c.pool_id = p.pool_id
  LEFT JOIN portfolio.holdings h ON h.position_id = pos.position_id AND h.status = 'open'
  LEFT JOIN wallet.wallets w ON w.id = h.wallet_id
  LEFT JOIN portfolio.valuations va ON va.holding_id = h.id
  WHERE v.vm = 'evm' AND v.family = 'tick' AND pos.position_model = 'nft' AND pos.custody = 'wallet'
    AND ({scope})
), matches AS MATERIALIZED (
  SELECT position_id, pool_id, chain_no, ltrim(encode(position_ref, 'hex'), '0') AS ref
  FROM market.positions
  WHERE status = 'open' AND position_model = 'nft'
    AND (chain_no, ltrim(encode(position_ref, 'hex'), '0')) IN (SELECT chain_no, ref FROM expected)
)
SELECT 1 AS n FROM expected WHERE consistent IS NOT TRUE
UNION ALL
SELECT 1 FROM expected e
JOIN matches other ON other.chain_no = e.chain_no AND other.ref = e.ref AND other.position_id <> e.position_id
JOIN market.pools p ON p.pool_id = other.pool_id
LEFT JOIN dex.contracts m ON m.deployment_id = p.deployment_id AND m.role = 'position_manager'
WHERE p.deployment_id = e.deployment_id OR m.address = e.manager
LIMIT 1
