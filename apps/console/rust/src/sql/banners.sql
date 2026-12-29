SELECT public_id AS id, level, message,
       CASE WHEN link_label IS NOT NULL AND link_url IS NOT NULL
            THEN json_build_object('label',link_label,'url',link_url) END AS link,
       to_char(starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "startsAt", to_char(ends_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "endsAt"
FROM content.banners WHERE ends_at IS NULL OR ends_at > date_trunc('milliseconds', now())
ORDER BY starts_at DESC, public_id LIMIT 50
