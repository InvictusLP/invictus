WITH clock AS (SELECT date_trunc('milliseconds', now()) AS at),
days AS (SELECT (at AT TIME ZONE 'UTC')::date - i AS day FROM clock, generate_series(0,$1::int-1) i),
daily AS (
 SELECT day, count(p.created_at) AS count FROM days
 LEFT JOIN users.principals p ON p.created_at >= day::timestamp AT TIME ZONE 'UTC'
 AND p.created_at < (day+1)::timestamp AT TIME ZONE 'UTC'
 GROUP BY day
), totals AS (SELECT status,count(*) AS count FROM users.principals GROUP BY status)
SELECT json_build_object('asOf',to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'windowDays',$1,
 'byStatus',coalesce((SELECT json_agg(totals ORDER BY status) FROM totals),'[]'),
 'perDay',(SELECT json_agg(daily ORDER BY day) FROM daily))::text FROM clock
