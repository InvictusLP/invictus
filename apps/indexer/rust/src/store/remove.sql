WITH changed AS (
 SELECT * FROM jsonb_to_recordset($2::jsonb) c(id bigint,height bigint,idx integer)
), owed AS (
 INSERT INTO market.pool_invalidations(chain_no,pool_id,block_number)
 SELECT $1,id,NULL FROM changed
 ON CONFLICT(chain_no,pool_id) DO UPDATE SET block_number=NULL
), keep AS (
 SELECT c.id,coalesce(s.block_number,c.height) AS height,s.block_time,s.sqrt_price,s.tick,
 s.reserve0,s.reserve1,s.active_bin_id,CASE WHEN s.block_number >= $3 THEN s.liquidity END AS liquidity,
 coalesce(s.block_number,c.height)*4294967296+coalesce(s.event_index,0) AS revision
 FROM changed c LEFT JOIN LATERAL (
 SELECT * FROM market.swaps s WHERE s.pool_id=c.id ORDER BY block_number DESC,event_index DESC LIMIT 1
 ) s ON true
 WHERE s.pool_id IS NULL OR (s.block_number,s.event_index)<=(c.height,c.idx)
)
UPDATE market.pool_state p SET block_number=k.height,block_time=coalesce(k.block_time,p.block_time),
 sqrt_price=k.sqrt_price,tick=k.tick,reserve0=k.reserve0,reserve1=k.reserve1,active_bin_id=k.active_bin_id,
 revision=k.revision,liquidity=k.liquidity+coalesce((
 SELECT sum(c.liquidity_delta) FROM market.pool_depth_changes c
 WHERE c.pool_id=k.id AND c.block_number*4294967296+c.event_index>k.revision
 AND c.tick_lower<=k.tick AND k.tick<c.tick_upper),0)
FROM keep k WHERE p.pool_id=k.id
