-- Only a pool predating the migration (or with changed units) needs discovery from raw history.
-- A late observation seeks the existing minutes whose trading interval it intersects.
WITH owed AS MATERIALIZED (
 SELECT pool_id,rebuild_all,revalue FROM market.pool_due WHERE pool_id=ANY($1)
 AND (rebuild_all OR revalue<>'{}') ORDER BY pool_id
)
SELECT q.pool_id,extract(epoch FROM k.starts_at)::bigint
FROM owed q CROSS JOIN LATERAL (
 SELECT m.starts_at FROM market.swap_minutes m
 WHERE NOT q.rebuild_all AND m.pool_id=q.pool_id AND q.revalue && tstzrange(m.first_at,m.last_at,'[]')
 UNION ALL
 SELECT t.starts_at FROM (
   SELECT date_trunc('minute',max(block_time)) AS newest,date_trunc('minute',min(block_time)) AS oldest
   FROM market.swaps WHERE pool_id=q.pool_id AND q.rebuild_all
 ) bounds CROSS JOIN LATERAL generate_series(
   greatest(bounds.oldest,bounds.newest-interval '2879 minutes',lower(q.revalue)),
   bounds.newest,interval '1 minute') t(starts_at)
 WHERE q.rebuild_all AND EXISTS (SELECT FROM market.swaps s WHERE s.pool_id=q.pool_id
   AND s.block_time>=t.starts_at AND s.block_time<t.starts_at+interval '1 minute')
 ORDER BY 1 LIMIT $2
) k ORDER BY q.pool_id,k.starts_at LIMIT $2
