WITH clock AS (SELECT date_trunc('milliseconds', now()) AS at),
waiting AS (
 SELECT channel,count(*) AS pending,min(uuid_extract_timestamp(id)) AS oldest
 FROM alert.deliveries WHERE status='pending' GROUP BY channel
), failures AS (
 SELECT channel,error AS reason,count(*) AS n FROM alert.deliveries,clock
 WHERE status='failed' AND acked_at >= at - $1::int * interval '1 hour'
 GROUP BY channel,error ORDER BY count(*) DESC,error LIMIT 20
), grouped AS (
 SELECT channel,json_agg(json_build_object('reason',reason,'count',n) ORDER BY n DESC,reason) AS failed
 FROM failures GROUP BY channel
)
SELECT json_build_object('asOf',to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'windowHours',$1,
 'telegram',json_build_object('linkedChats',users.count_telegram_links()),
 'channels',coalesce((SELECT json_agg(json_build_object(
   'channel',channel,'pending',coalesce(pending,0),'failed',coalesce(failed,'[]'),
   'oldestPendingAgeSeconds',CASE WHEN oldest IS NOT NULL THEN greatest(0, round(extract(epoch FROM (at - date_trunc('milliseconds', oldest))))) END
 ) ORDER BY channel) FROM waiting FULL JOIN grouped USING(channel)),'[]'))::text FROM clock
