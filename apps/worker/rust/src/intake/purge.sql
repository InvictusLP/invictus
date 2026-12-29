WITH cutoff AS (SELECT timestamptz 'epoch'+$1::bigint * interval '1 ms' AS at)
DELETE FROM system.idempotency_keys WHERE expires_at < (SELECT at FROM cutoff)
AND (principal_id,key) IN (
  SELECT principal_id,key FROM system.idempotency_keys
  WHERE expires_at < (SELECT at FROM cutoff) ORDER BY expires_at LIMIT $2::integer
)
