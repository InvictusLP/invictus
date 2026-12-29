SELECT a.id, a.public_id AS "publicId", a.release_version AS "releaseVersion",
       to_char(a.published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "publishedAt", count(s.id) AS slides
FROM content.announcements a LEFT JOIN content.announcement_slides s ON s.announcement_id = a.id
GROUP BY a.id ORDER BY (a.published_at IS NULL) DESC, a.published_at DESC NULLS LAST, a.id DESC LIMIT 100
