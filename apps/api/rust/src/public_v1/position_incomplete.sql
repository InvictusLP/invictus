EXISTS (
  SELECT 1
  FROM market.positions q
  JOIN market.pools qp ON qp.pool_id = q.pool_id
  JOIN dex.variants qv ON qv.variant_id = qp.variant_id
  JOIN asset.tokens q0 ON q0.token_id = qp.token0_id
  JOIN asset.tokens q1 ON q1.token_id = qp.token1_id
  LEFT JOIN market.pool_cards qc ON qc.pool_id = qp.pool_id
  WHERE q.position_id = {position}
    AND qv.vm = 'evm' AND qv.family = 'tick' AND q.position_model = 'nft' AND q.custody = 'wallet'
    AND (q.liquidity IS NULL OR q.range_lower IS NULL OR qc.base_token_id IS NULL OR qc.quote_token_id IS NULL
      OR q0.decimals IS NULL OR coalesce(q0.symbol, '') = '' OR coalesce(q0.name, '') = ''
      OR q1.decimals IS NULL OR coalesce(q1.symbol, '') = '' OR coalesce(q1.name, '') = ''
      OR NOT EXISTS (
        SELECT 1 FROM portfolio.holdings qh JOIN portfolio.valuations qa ON qa.holding_id = qh.id
        WHERE qh.position_id = q.position_id AND qh.status = 'open'))
)
