WITH clock AS (SELECT date_trunc('milliseconds', now()) AS at),
outbox AS (
 SELECT topic,count(*) AS pending,min(created_at) AS oldest FROM system.outbox
 WHERE dispatched_at IS NULL GROUP BY topic
), hooks AS (
 SELECT provider,count(*) AS pending,min(received_at) AS oldest FROM system.inbound_webhooks
 WHERE processed_at IS NULL GROUP BY provider
)
SELECT json_build_object('asOf',to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 'outbox',coalesce((SELECT json_agg(json_build_object('topic',topic,'pending',pending,
   'oldestAgeSeconds',greatest(0, round(extract(epoch FROM (at - date_trunc('milliseconds', oldest)))))) ORDER BY oldest,topic) FROM outbox),'[]'),
 'webhooks',coalesce((SELECT json_agg(json_build_object('provider',provider,'pending',pending,
   'oldestAgeSeconds',greatest(0, round(extract(epoch FROM (at - date_trunc('milliseconds', oldest)))))) ORDER BY oldest,provider) FROM hooks),'[]'),
 'workerQueues',json_build_object('state','unavailable','reason','the console has no access to the queue Redis')
)::text FROM clock
