WITH held AS MATERIALIZED (
  SELECT h.id, h.position_id, w.vm, w.address
  FROM portfolio.holdings h
  {wallet}
  WHERE h.status = 'open'
), visible AS MATERIALIZED (
  SELECT position_id FROM held
  UNION
  SELECT pos.position_id
  FROM wallet.wallets w JOIN market.positions pos ON pos.owner = w.address AND pos.status = 'open'
  WHERE w.vm = 'evm' AND w.removed_at IS NULL AND pos.liquidity IS DISTINCT FROM 0
), expected AS MATERIALIZED (
  SELECT pos.position_id, ltrim(pos.position_ref, '\x00'::bytea) AS ref, pos.chain_no, p.deployment_id,
    m.address AS manager,
    va.holding_id IS NULL OR pos.liquidity IS NULL OR pos.range_lower IS NULL
      OR c.base_token_id IS NULL OR c.quote_token_id IS NULL
      OR t0.decimals IS NULL OR coalesce(t0.symbol, '') = '' OR coalesce(t0.name, '') = ''
      OR t1.decimals IS NULL OR coalesce(t1.symbol, '') = '' OR coalesce(t1.name, '') = '' AS is_missing,
    (pos.status <> 'open' OR h.vm <> 'evm' OR h.address <> pos.owner
      OR (pos.liquidity = 0 AND (va.amount0 <> 0 OR va.amount1 <> 0))
      OR va.in_range <> (pos.range_lower <= va.pool_tick AND va.pool_tick < pos.range_upper) OR NOT ch.enabled
      OR c.chain_no <> p.chain_no OR c.variant_id <> v.variant_id OR c.protocol_id <> v.protocol_id
      OR (c.base_token_id, c.quote_token_id) NOT IN ((p.token0_id, p.token1_id), (p.token1_id, p.token0_id))) IS TRUE
      AS is_contradictory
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
  LEFT JOIN held h ON h.position_id = pos.position_id
  LEFT JOIN portfolio.valuations va ON va.holding_id = h.id
  WHERE v.vm = 'evm' AND v.family = 'tick' AND pos.position_model = 'nft' AND pos.custody = 'wallet'
    AND ({scope})
), twins AS MATERIALIZED (
  SELECT e.position_id, other.position_id AS twin_id, p.deployment_id = e.deployment_id OR m.address = e.manager AS is_same
  FROM expected e
  JOIN market.positions other ON ltrim(other.position_ref, '\x00'::bytea) = e.ref AND other.chain_no = e.chain_no
    AND other.position_id <> e.position_id
  JOIN market.pools p ON p.pool_id = other.pool_id
  LEFT JOIN dex.contracts m ON m.deployment_id = p.deployment_id AND m.role = 'position_manager'
  WHERE other.position_model = 'nft'
    AND (other.status = 'open' OR other.position_id IN (SELECT position_id FROM held))
), withheld AS (
  SELECT * FROM expected
  WHERE is_missing OR is_contradictory OR position_id IN (SELECT position_id FROM twins WHERE is_same)
)
SELECT EXISTS (SELECT 1 FROM twins WHERE is_same IS NULL AND twin_id IN (SELECT position_id FROM visible)) AS ambiguous,
  (SELECT count(DISTINCT (chain_no, coalesce(encode(manager, 'hex'), deployment_id::text), ref))::int FROM withheld)
    AS pending,
  ARRAY(SELECT position_id FROM withheld) AS withheld
