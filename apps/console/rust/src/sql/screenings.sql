SELECT id, vm, encode(address,'hex') AS address, purpose, to_char(checked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "checkedAt"
FROM compliance.screenings
WHERE matched AND ($1::text IS NULL OR (checked_at,id)<(
    -- Wire dates carry milliseconds. Recover the exact boundary to avoid skipping rows within that millisecond.
    coalesce((SELECT boundary.checked_at FROM compliance.screenings boundary
      WHERE boundary.id=$2::text::uuid AND boundary.checked_at >= $1::text::timestamptz
        AND boundary.checked_at < $1::text::timestamptz + interval '1 millisecond'
      ORDER BY boundary.checked_at DESC LIMIT 1), $1::text::timestamptz),
    $2::text::uuid))
ORDER BY checked_at DESC,id DESC LIMIT $3
