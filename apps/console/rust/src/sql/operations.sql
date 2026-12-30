WITH clock AS (SELECT date_trunc('milliseconds', now()) AS at),
stuck AS (
 SELECT public_id AS id, kind, chain_no AS "chainNo", status, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
        to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "updatedAt", greatest(0, round(extract(epoch FROM (at - date_trunc('milliseconds', updated_at))))) AS "stuckForSeconds"
 FROM execution.operations, clock
 WHERE status IN ('submitted','pending') AND updated_at < at - $1::int * interval '1 minute'
 ORDER BY updated_at,public_id LIMIT ($2::int+1)
)
SELECT json_build_object('asOf',to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'stuckAfterMinutes',$1,
 'truncated',(SELECT count(*)>$2 FROM stuck),
 'items',coalesce((SELECT json_agg(s) FROM (SELECT * FROM stuck LIMIT $2::int) s),'[]'))::text
FROM clock
