WITH joined AS (
 DELETE FROM market.candle_coverage
 WHERE pool_id=$1::bigint AND basis='swap' AND source='history'
   AND starts_at<=to_timestamp($3::bigint) AND ends_at>=to_timestamp($2::bigint)
 RETURNING resolution,starts_at,ends_at
)
INSERT INTO market.candle_coverage(pool_id,resolution,starts_at,ends_at,basis,source)
SELECT $1,r.resolution,least(to_timestamp($2::bigint),min(j.starts_at)),
  greatest(to_timestamp($3::bigint),max(j.ends_at)),'swap','history'
FROM unnest(ARRAY['1m','5m','15m','30m','1h','1d']) r(resolution)
LEFT JOIN joined j USING(resolution) GROUP BY r.resolution
