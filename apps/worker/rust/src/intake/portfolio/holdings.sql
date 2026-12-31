INSERT INTO portfolio.holdings AS o(principal_id,wallet_id,position_id,status,opened_at,closed_at,partial)
SELECT w.principal_id,w.id,$3::bigint,CASE WHEN h.closed IS NULL THEN 'open' ELSE 'closed' END,
       to_timestamp(h.opened),to_timestamp(h.closed),true
FROM jsonb_to_recordset($1::text::jsonb) AS h(opened bigint,closed bigint)
JOIN wallet.wallets w ON w.address=decode($2,'hex') AND w.vm='evm' AND w.removed_at IS NULL
-- A principal has one open holding per position, so the ended ones are written first.
ORDER BY h.closed NULLS LAST,h.opened
ON CONFLICT(principal_id,position_id,opened_at) DO UPDATE
SET status='closed',closed_at=excluded.closed_at,revision=o.revision+1
WHERE o.status='open' AND excluded.status='closed'
