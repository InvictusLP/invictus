SELECT id, principal_id AS "principalId", reason, to_char(opened_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "openedAt",
       decision, to_char(decided_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "decidedAt"
FROM compliance.suspensions
WHERE (NOT $4::boolean OR decision IS NULL)
  AND ($1::text IS NULL OR (opened_at,id)<(
    -- Wire dates carry milliseconds. Recover the exact boundary to avoid skipping rows within that millisecond.
    coalesce((SELECT boundary.opened_at FROM compliance.suspensions boundary
      WHERE boundary.id=$2::text::uuid AND boundary.opened_at >= $1::text::timestamptz
        AND boundary.opened_at < $1::text::timestamptz + interval '1 millisecond'
      ORDER BY boundary.opened_at DESC LIMIT 1), $1::text::timestamptz),
    $2::text::uuid))
ORDER BY opened_at DESC,id DESC LIMIT $3
