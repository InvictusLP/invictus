WITH targets AS MATERIALIZED (
 SELECT token_id FROM asset.tokens WHERE chain_no=$1 AND (token_id=ANY($3) OR equivalent_id=ANY($3))
), anchors AS MATERIALIZED (
 SELECT token_id FROM asset.tokens WHERE chain_no=$1 AND (token_id=ANY($4) OR equivalent_id=ANY($4))
), direct AS MATERIALIZED (
 SELECT p.pool_id,p.token0_id,p.token1_id FROM market.pools p
 WHERE p.chain_no=$1 AND p.status='verified'
   AND (p.token0_id IN (SELECT token_id FROM targets) OR p.token1_id IN (SELECT token_id FROM targets))
 ORDER BY p.pool_id LIMIT $2
), middle AS (
 SELECT token0_id AS id FROM direct UNION SELECT token1_id FROM direct
 EXCEPT SELECT token_id FROM anchors
), candidates AS (
 SELECT pool_id FROM direct UNION
 SELECT p.pool_id FROM market.pools p WHERE p.chain_no=$1 AND p.status='verified' AND (
  (p.token0_id IN (SELECT id FROM middle) AND p.token1_id IN (SELECT token_id FROM anchors))
  OR (p.token1_id IN (SELECT id FROM middle) AND p.token0_id IN (SELECT token_id FROM anchors)))
)
SELECT p.pool_id,coalesce(a.equivalent_id,a.token_id),coalesce(b.equivalent_id,b.token_id),
 a.decimals,b.decimals,s.reserve0::text,s.reserve1::text,
 CASE p.family WHEN 'tick' THEN s.sqrt_price::text END,extract(epoch FROM s.block_time)::bigint
FROM candidates c JOIN market.pools p USING(pool_id) JOIN market.pool_state s USING(pool_id)
JOIN asset.tokens a ON a.token_id=p.token0_id JOIN asset.tokens b ON b.token_id=p.token1_id
WHERE (SELECT count(*) FROM direct)<$2 AND p.curve IS NULL AND s.reserve0>0 AND s.reserve1>0 AND p.pool_model<>'singleton'
 AND (p.family='reserve' OR (p.family='tick' AND s.sqrt_price>0))
 AND a.decimals IS NOT NULL AND b.decimals IS NOT NULL
 AND coalesce(a.equivalent_id,a.token_id)<>coalesce(b.equivalent_id,b.token_id)
LIMIT $2
