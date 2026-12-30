WITH bounds AS (
 SELECT to_timestamp($2::bigint) AS lo,to_timestamp($3::bigint) AS hi
), cut AS (
 DELETE FROM market.candle_coverage USING bounds
 WHERE pool_id=$1::bigint AND basis='provider' AND starts_at<hi AND ends_at>lo
 RETURNING resolution,starts_at,ends_at
)
INSERT INTO market.candle_coverage(pool_id,resolution,starts_at,ends_at,basis,source)
SELECT $1,resolution,v.s,v.e,'provider','provider'
FROM cut,bounds,LATERAL (VALUES (starts_at,least(ends_at,lo)),(greatest(starts_at,hi),ends_at)) v(s,e)
WHERE v.s<v.e
