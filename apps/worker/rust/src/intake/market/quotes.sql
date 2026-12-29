-- Advance one registered feed by one bounded page on this chain.
WITH pending AS MATERIALIZED (
 SELECT o.token_id,o.observed_at,o.after_pool FROM asset.usd_observations o
 JOIN asset.tokens t USING(token_id) WHERE t.chain_no=$1 AND o.after_pool IS NOT NULL
 ORDER BY o.observed_at,o.token_id LIMIT 1 FOR UPDATE OF o SKIP LOCKED
), page AS MATERIALIZED (
 SELECT p.pool_id FROM pending o CROSS JOIN LATERAL (
   (SELECT pool_id FROM market.pool_due WHERE token0_id=o.token_id AND pool_id>o.after_pool
    ORDER BY pool_id LIMIT $2)
   UNION ALL
   (SELECT pool_id FROM market.pool_due WHERE token1_id=o.token_id AND pool_id>o.after_pool
    ORDER BY pool_id LIMIT $2)
   ORDER BY pool_id LIMIT $2
 ) p
), marked AS (
 UPDATE market.pool_due q SET price_at=now() FROM page p WHERE p.pool_id=q.pool_id
), moved AS (
 UPDATE asset.usd_observations o SET after_pool=(SELECT CASE WHEN count(*)=$2 THEN max(pool_id) END FROM page)
 FROM pending p WHERE o.token_id=p.token_id AND o.observed_at=p.observed_at RETURNING 1
)
SELECT EXISTS(SELECT FROM moved)
