-- The pools of one chain that can price a token: their price and what they hold are both measured. Tokens are folded onto
-- the one they are 1:1 with, so WETH and ETH are one. An EVM chain is read block by block for every pool, so a quiet
-- pool holds at the latest block any pool moved in; on Solana each pool has its own cursor and is as old as its state.
WITH states AS (
  SELECT p.pool_id, p.family, p.curve, p.token0_id, p.token1_id, s.reserve0, s.reserve1, s.sqrt_price, s.block_time,
         max(s.block_time) OVER () AS latest
  FROM market.pools p JOIN market.pool_state s USING (pool_id)
  WHERE p.chain_no = $1 AND p.status IN ('discovered', 'verified')
)
SELECT s.pool_id, coalesce(a.equivalent_id, a.token_id), coalesce(b.equivalent_id, b.token_id), a.decimals, b.decimals,
       s.reserve0::text, s.reserve1::text, CASE s.family WHEN 'tick' THEN s.sqrt_price::text END,
       extract(epoch FROM CASE a.vm WHEN 'evm' THEN s.latest ELSE s.block_time END)::bigint
FROM states s
JOIN asset.tokens a ON a.token_id = s.token0_id
JOIN asset.tokens b ON b.token_id = s.token1_id
WHERE s.curve IS NULL AND s.reserve0 > 0 AND s.reserve1 > 0
  AND (s.family = 'reserve' OR (s.family = 'tick' AND s.sqrt_price > 0))
  AND a.decimals IS NOT NULL AND b.decimals IS NOT NULL
  AND coalesce(a.equivalent_id, a.token_id) <> coalesce(b.equivalent_id, b.token_id)
ORDER BY s.pool_id
LIMIT $2
