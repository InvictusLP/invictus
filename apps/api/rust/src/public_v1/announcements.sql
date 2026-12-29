WITH release AS (
    SELECT id, release_version
    FROM content.announcements
    WHERE published_at <= CURRENT_TIMESTAMP
    ORDER BY published_at DESC, id DESC
    LIMIT 1
), slides AS (
    SELECT s.seq, s.id::text, s.title, s.body, s.media_kind,
           left(s.media_url, 501) AS media_url, left(s.poster_url, 501) AS poster_url,
           s.alt, s.link_label, left(s.link_url, 501) AS link_url
    FROM content.announcement_slides s
    JOIN release a ON s.announcement_id = a.id
    ORDER BY s.seq
    LIMIT 12
), banners AS (
    SELECT b.public_id AS id, b.level, b.message, b.link_label,
           left(b.link_url, 501) AS link_url, b.starts_at
    FROM content.banners b
    WHERE b.starts_at <= CURRENT_TIMESTAMP AND (b.ends_at IS NULL OR b.ends_at > CURRENT_TIMESTAMP)
    ORDER BY b.starts_at DESC, b.public_id
    LIMIT 3
)
SELECT json_build_object(
    'version', (SELECT release_version FROM release),
    'asOf', floor(extract(epoch FROM CURRENT_TIMESTAMP))::bigint,
    'updates', coalesce((SELECT json_agg(slides ORDER BY seq) FROM slides), '[]'::json),
    'banners', coalesce((SELECT json_agg(banners ORDER BY starts_at DESC, id) FROM banners), '[]'::json)
) AS snapshot
