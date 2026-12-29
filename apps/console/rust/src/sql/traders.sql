SELECT principal_id AS "principalId", alias, status, status_reason AS "statusReason",
       copyable, to_char(listed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "listedAt"
FROM social.traders
WHERE ($4::text IS NULL OR status=$4)
  AND ($1::text IS NULL OR (listed_at,principal_id)<(
    -- Wire dates carry milliseconds. Recover the exact boundary to avoid skipping rows within that millisecond.
    coalesce((SELECT boundary.listed_at FROM social.traders boundary
      WHERE boundary.principal_id=$2::text::uuid AND boundary.listed_at >= $1::text::timestamptz
        AND boundary.listed_at < $1::text::timestamptz + interval '1 millisecond'
      ORDER BY boundary.listed_at DESC LIMIT 1), $1::text::timestamptz),
    $2::text::uuid))
ORDER BY listed_at DESC,principal_id DESC LIMIT $3
