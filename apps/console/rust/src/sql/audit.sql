SELECT id::text AS id, to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "occurredAt", actor_kind AS "actorKind",
       actor_id AS "actorId", action, subject, details
FROM audit.log WHERE occurred_at >= $1::text::timestamptz AND occurred_at < $2::text::timestamptz
 AND ($3::text IS NULL OR actor_id=$3::text::uuid)
 AND ($4::text IS NULL OR action=$4) AND ($5::text IS NULL OR subject=$5)
 AND ($6::text IS NULL OR (occurred_at,id)<(
    -- Wire dates carry milliseconds. Recover the exact boundary to avoid skipping rows within that millisecond.
    coalesce((SELECT boundary.occurred_at FROM audit.log boundary
      WHERE boundary.id=$7::bigint AND boundary.occurred_at >= $6::text::timestamptz
        AND boundary.occurred_at < $6::text::timestamptz + interval '1 millisecond'
      ORDER BY boundary.occurred_at DESC LIMIT 1), $6::text::timestamptz),
    $7::bigint))
ORDER BY occurred_at DESC,audit.log.id DESC LIMIT $8
