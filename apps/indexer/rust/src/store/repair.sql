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
 SELECT DISTINCT date_trunc('minute',s.block_time) FROM market.swaps s
 WHERE q.rebuild_all AND s.pool_id=q.pool_id AND s.block_time>=greatest(
    (SELECT date_trunc('minute',max(block_time))-interval '2879 minutes' FROM market.swaps WHERE pool_id=q.pool_id),
    lower(q.revalue))
 ORDER BY 1 LIMIT $2
) k ORDER BY q.pool_id,k.starts_at LIMIT $2
