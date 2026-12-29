WITH input AS (
 SELECT i.pool_id,i.resolution,i.seconds,to_timestamp(i.ends_at) AS ends_at
 FROM jsonb_to_recordset($1::jsonb) i(pool_id bigint,resolution text,seconds integer,ends_at bigint)
), extended AS (
 UPDATE market.candle_coverage c SET ends_at=greatest(c.ends_at,i.ends_at)
 FROM input i WHERE c.pool_id=i.pool_id AND c.resolution=i.resolution AND c.basis='swap' AND c.source='indexer'
 RETURNING c.pool_id,c.resolution
), starts AS (
 SELECT i.pool_id,i.resolution,i.ends_at,to_timestamp(ceil((extract(epoch FROM first.at)+1)/i.seconds)*i.seconds) AS starts_at
 FROM input i CROSS JOIN LATERAL (SELECT min(block_time) AS at FROM market.swaps s WHERE s.pool_id=i.pool_id) first
 WHERE first.at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM extended e WHERE e.pool_id=i.pool_id AND e.resolution=i.resolution)
)
INSERT INTO market.candle_coverage(pool_id,resolution,starts_at,ends_at,basis,source)
SELECT pool_id,resolution,starts_at,ends_at,'swap','indexer' FROM starts WHERE starts_at<ends_at
