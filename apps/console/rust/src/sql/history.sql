SELECT revision::text AS revision, value, changed_by AS "changedBy",
       to_char(changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "changedAt", reason, rollback_of::text AS "rollbackOf"
FROM system.settings_history WHERE key=$1 ORDER BY system.settings_history.revision DESC LIMIT 50
