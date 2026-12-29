UPDATE console.sessions s
SET last_active_at = GREATEST(s.last_active_at, statement_timestamp())
FROM console.maintainers m
WHERE m.id = s.maintainer_id AND m.removed_at IS NULL
  AND s.token_hash = $1 AND s.device_hash = $2 AND s.ended_at IS NULL
  AND s.started_at > statement_timestamp() - ($4::BIGINT * interval '1 millisecond')
  AND s.last_active_at > statement_timestamp() - ($3::BIGINT * interval '1 millisecond')
  AND m.role IN ('viewer','operator','admin')
RETURNING m.id::text AS maintainer_id, m.name, m.login, m.role
