WITH clock AS (
 SELECT t AS at,date_trunc('day',t,'UTC') AS until FROM (SELECT timestamptz 'epoch'+$3::bigint*interval '1 ms' AS t) input
), counts AS (
 SELECT n.principal_id,n.title,count(*) AS n
 FROM alert.notifications n JOIN alert.rules r ON r.id=n.rule_id AND r.principal_id=n.principal_id
 CROSS JOIN clock WHERE n.created_at>=clock.until-interval '24 hours' AND n.created_at<clock.until
   AND r.delivery->>'digest'='daily' AND r.delivery->'channels' ? 'telegram'
   AND n.principal_id>$1::text::uuid GROUP BY n.principal_id,n.title
), ranked AS (
 SELECT *,row_number() OVER (PARTITION BY principal_id ORDER BY n DESC,lower(title),title) AS rank FROM counts
), page AS MATERIALIZED (
 SELECT principal_id AS id,sum(n)::bigint AS total,count(*) AS kinds,
   string_agg('- '||title||CASE WHEN n>1 THEN ' (x'||n||')' ELSE '' END,chr(10) ORDER BY rank)
     FILTER (WHERE rank<=$4::integer) AS lines
 FROM ranked GROUP BY principal_id ORDER BY principal_id LIMIT $2::integer
), messages AS (
 SELECT *,to_char((clock.until AT TIME ZONE 'UTC')-interval '1 day','YYYY-MM-DD') AS day,
   total||CASE WHEN total=1 THEN ' alert' ELSE ' alerts' END AS summary
 FROM page CROSS JOIN clock
), made AS (
 INSERT INTO alert.notifications(principal_id,kind,title,href,payload,created_at)
 SELECT id,'info','Daily digest: '||summary,'/alerts',jsonb_build_object('digest',day),at FROM messages
 ON CONFLICT DO NOTHING RETURNING id,principal_id
), sent AS (
 INSERT INTO alert.deliveries(principal_id,notification_id,channel,status,message)
 SELECT m.principal_id,m.id,'telegram','pending',
   jsonb_build_object('kind','alert','href','/alerts','text',
     left('Daily digest of '||x.day||': '||x.summary||chr(10)||x.lines||
       CASE WHEN x.kinds>$4 THEN chr(10)||'and '||(x.kinds-$4)||' more kinds' ELSE '' END,4096))
 FROM made m JOIN messages x ON x.id=m.principal_id
 ON CONFLICT(notification_id,channel) DO NOTHING
)
SELECT max(id::text),count(*),(SELECT count(*) FROM made) FROM page
