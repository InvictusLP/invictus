-- Only complete UTC days before the first indexer range can be replayed.
-- At most seven disjoint whole-day ranges intersect this window. Return an
-- eighth if present so a malformed set fails closed instead of being truncated.
WITH anchor AS (
  SELECT source, starts_at, ends_at, date_bin('24 hours', starts_at, timestamptz 'epoch') AS boundary
  FROM market.candle_coverage
  WHERE pool_id=$1 AND resolution='1m' AND basis='swap' AND source='indexer'
  ORDER BY starts_at LIMIT 1
)
SELECT source, extract(epoch FROM starts_at)::bigint, extract(epoch FROM ends_at)::bigint
FROM (
  SELECT source, starts_at, ends_at FROM anchor
  UNION ALL
  (SELECT h.source, h.starts_at, h.ends_at
   FROM market.candle_coverage h CROSS JOIN anchor a
   WHERE h.pool_id=$1 AND h.resolution='1m' AND h.basis='swap' AND h.source='history'
     AND tstzrange(h.starts_at,h.ends_at) && tstzrange(a.boundary - interval '168 hours',a.boundary)
   LIMIT 8)
) coverage
ORDER BY starts_at
