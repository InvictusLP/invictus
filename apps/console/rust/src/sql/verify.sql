WITH newest AS (SELECT * FROM audit.log ORDER BY id DESC LIMIT $1),
chained AS (SELECT *, lag(hash) OVER (ORDER BY id) AS before_hash FROM newest),
result AS (
 SELECT count(*) AS checked,
   min(id) FILTER (WHERE hash <> sha256(prev_hash || convert_to(concat_ws('|', (occurred_at AT TIME ZONE 'UTC')::text,
      actor_kind, actor_id::text, action, coalesce(subject, ''), coalesce(details, '{}'::jsonb)::text), 'UTF8'))
    OR (before_hash IS NOT NULL AND prev_hash <> before_hash)) AS bad
 FROM chained
)
SELECT json_build_object('checked',checked,'intact',bad IS NULL,'firstBad',bad::text)::text FROM result
