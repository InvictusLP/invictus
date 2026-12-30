-- Only a pool predating the migration (or with changed units) needs discovery from raw history.
-- A late observation seeks the existing minutes whose trading interval it intersects. The rebuild comes
-- first, so prices that keep arriving never hold it back.
WITH owed AS MATERIALIZED (
 SELECT pool_id,rebuild_from_at,revalue FROM market.pool_due WHERE pool_id=ANY($1)
 AND (rebuild_from_at IS NOT NULL OR revalue<>'{}') ORDER BY pool_id
)
SELECT q.pool_id,extract(epoch FROM k.starts_at)::bigint,k.rebuilding
FROM owed q CROSS JOIN LATERAL (
 SELECT m.starts_at,false AS rebuilding FROM market.swap_minutes m
 WHERE m.pool_id=q.pool_id AND q.revalue && tstzrange(m.first_at,m.last_at,'[]')
   AND m.starts_at>coalesce(lower(q.revalue),'-infinity')-interval '1 minute'
   AND m.starts_at<coalesce(upper(q.revalue),'infinity')
   AND (q.rebuild_from_at IS NULL OR m.starts_at<q.rebuild_from_at)
 UNION ALL
 SELECT t.starts_at,true FROM (
   SELECT date_trunc('minute',max(block_time)) AS newest,date_trunc('minute',min(block_time)) AS oldest
   FROM market.swaps WHERE pool_id=q.pool_id AND q.rebuild_from_at IS NOT NULL
 ) bounds CROSS JOIN LATERAL generate_series(
   greatest(bounds.oldest,bounds.newest-interval '2879 minutes',q.rebuild_from_at),
   bounds.newest,interval '1 minute') t(starts_at)
 WHERE EXISTS (SELECT FROM market.swaps s WHERE s.pool_id=q.pool_id
   AND s.block_time>=t.starts_at AND s.block_time<t.starts_at+interval '1 minute')
 ORDER BY 2 DESC,1 LIMIT $2
) k ORDER BY q.pool_id,k.rebuilding DESC,k.starts_at LIMIT $2
