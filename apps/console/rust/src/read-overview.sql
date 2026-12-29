WITH clock AS (SELECT date_trunc('milliseconds', statement_timestamp()) AS at)
SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS as_of,
       (SELECT count(*) FROM compliance.suspensions WHERE decision IS NULL) AS open_suspensions,
       (SELECT count(*) FROM dex.hooks WHERE review = 'unchecked') AS unchecked_hooks,
       (SELECT count(*) FROM users.invitations
         WHERE used_by IS NULL AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > at)) AS active_invitations,
       (SELECT count(*) FROM users.access_rules WHERE effect = 'ban' AND revoked_at IS NULL) AS active_bans,
       (SELECT count(*) FROM content.banners
         WHERE starts_at <= at AND (ends_at IS NULL OR ends_at > at)) AS active_banners
FROM clock
