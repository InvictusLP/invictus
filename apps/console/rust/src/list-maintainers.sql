SELECT m.id::text AS id, m.name, m.login, m.role,
  CASE WHEN m.removed_at IS NULL THEN NULL
       WHEN isfinite(m.removed_at) THEN to_char(m.removed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
       ELSE '' END AS removed_at,
  (SELECT count(*) FROM console.passkeys p
    WHERE p.maintainer_id=m.id AND p.removed_at IS NULL) AS passkeys,
  (SELECT count(*) FROM console.sessions s
    WHERE s.maintainer_id=m.id AND s.ended_at IS NULL) AS sessions
FROM console.maintainers m
ORDER BY m.removed_at IS NOT NULL, m.login
LIMIT 1001
