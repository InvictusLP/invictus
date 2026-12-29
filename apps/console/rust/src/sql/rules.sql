SELECT id, effect, subject_kind AS "subjectKind", subject, reason,
       to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt", to_char(revoked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "revokedAt"
FROM users.access_rules ORDER BY created_at DESC, id DESC LIMIT 200
