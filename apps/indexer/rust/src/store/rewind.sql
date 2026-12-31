WITH latest AS (
 SELECT DISTINCT ON (pool_id) pool_id,block_number,event_index,block_time,sqrt_price,tick,liquidity,reserve0,reserve1,active_bin_id
 FROM (
 SELECT pool_id,block_number,event_index,block_time,sqrt_price,tick,liquidity,reserve0,reserve1,active_bin_id
 FROM market.swaps WHERE pool_id=ANY($1)
 UNION ALL
 SELECT pool_id,block_number,event_index,block_time,NULL,NULL,NULL,reserve0,reserve1,NULL
 FROM market.pool_reserves WHERE pool_id=ANY($1)
 ) e ORDER BY pool_id,block_number DESC,event_index DESC
), targets AS (
 SELECT id AS pool_id,coalesce(l.block_number,$2::bigint) AS height,l.block_time,l.sqrt_price,l.tick,l.liquidity,
 l.reserve0,l.reserve1,l.active_bin_id,coalesce(l.block_number,$2)*4294967296+coalesce(l.event_index,0) AS revision
 FROM unnest($1::bigint[]) id LEFT JOIN latest l ON l.pool_id=id
), moves AS (
 SELECT t.pool_id,sum(c.liquidity_delta) AS delta FROM targets t JOIN market.pool_depth_changes c USING(pool_id)
 WHERE c.block_number*4294967296+c.event_index>t.revision AND t.tick>=c.tick_lower AND t.tick<c.tick_upper
 GROUP BY t.pool_id
)
UPDATE market.pool_state p SET block_number=t.height,block_time=coalesce(t.block_time,p.block_time),
 sqrt_price=t.sqrt_price,tick=t.tick,liquidity=t.liquidity+coalesce(m.delta,0),reserve0=t.reserve0,reserve1=t.reserve1,
 active_bin_id=t.active_bin_id,revision=t.revision FROM targets t LEFT JOIN moves m USING(pool_id) WHERE p.pool_id=t.pool_id
