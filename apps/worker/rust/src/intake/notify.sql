, made AS (
 INSERT INTO alert.notifications(principal_id,rule_id,kind,subject,title,href,payload,created_at)
 SELECT principal_id,id,kind,subject,title,href,payload,clock.at FROM notes CROSS JOIN clock
 ON CONFLICT DO NOTHING RETURNING id,rule_id,principal_id,title,href
), rules AS (
 UPDATE alert.rules r SET last_fired_at=clock.at FROM clock WHERE r.id IN (SELECT rule_id FROM made)
 RETURNING r.id,r.delivery
), telegram AS (
 SELECT m.*,r.delivery#>>'{quietHours,from}' AS starts,r.delivery#>>'{quietHours,to}' AS ends,
   to_char(clock.at AT TIME ZONE tz.name,'HH24:MI') AS local_time
 FROM made m JOIN rules r ON r.id=m.rule_id CROSS JOIN clock
 LEFT JOIN pg_timezone_names tz ON tz.name=r.delivery#>>'{quietHours,timeZone}'
 WHERE r.delivery->'channels' ? 'telegram' AND r.delivery->>'digest' IS DISTINCT FROM 'daily'
), sent AS (
 INSERT INTO alert.deliveries(principal_id,notification_id,channel,status,message)
 SELECT principal_id,id,'telegram','pending',jsonb_build_object('kind','alert','text',title,'href',href)
 FROM telegram WHERE local_time IS NULL OR NOT CASE WHEN starts<=ends
     THEN local_time>=starts AND local_time<ends ELSE local_time>=starts OR local_time<ends END
 ON CONFLICT(notification_id,channel) DO NOTHING
)
SELECT max(id::text),count(*),(SELECT count(*) FROM made) FROM page
