WITH clock AS (SELECT timestamptz 'epoch'+$3::bigint*interval '1 ms' AS at),
page AS MATERIALIZED (
 SELECT id,principal_id,public_id FROM (
   SELECT s.id,s.principal_id,s.public_id FROM users.sessions s CROSS JOIN clock
   WHERE $5::text='new-login' AND s.created_at>clock.at-$4::integer*interval '1 second'
     AND EXISTS (SELECT FROM users.sessions o WHERE o.principal_id=s.principal_id AND o.created_at<s.created_at)
   UNION ALL
   SELECT u.id,u.principal_id,u.public_id FROM users.step_ups u CROSS JOIN clock
   WHERE $5='key-export' AND u.action='export-key' AND u.used_at>clock.at-$4::integer*interval '1 second'
 ) events WHERE id>$1::text::uuid ORDER BY id LIMIT $2::integer
), notes AS (
 SELECT r.id,r.principal_id,r.kind,r.subject,r.delivery,
   CASE WHEN r.kind='new-login' THEN 'New sign-in to your account' ELSE 'A wallet key was exported' END AS title,
   '/settings' AS href,jsonb_build_object(CASE WHEN r.kind='new-login' THEN 'session' ELSE 'stepUp' END,p.public_id) AS payload
 FROM page p JOIN alert.rules r ON r.principal_id=p.principal_id CROSS JOIN clock
 WHERE r.kind=$5 AND r.enabled AND r.deleted_at IS NULL AND r.subject IS NULL
   AND (r.muted_until IS NULL OR r.muted_until<=clock.at)
)
