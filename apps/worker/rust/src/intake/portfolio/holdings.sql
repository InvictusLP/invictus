INSERT INTO portfolio.holdings(principal_id,wallet_id,position_id,status,opened_at,closed_at,partial)
SELECT w.principal_id,w.id,p.position_id,CASE WHEN h.closed IS NULL THEN 'open' ELSE 'closed' END,
       to_timestamp(h.opened),to_timestamp(h.closed),jsonb_array_length(h.moves)>0
FROM jsonb_to_recordset($1::text::jsonb) AS h(position_ref text,opened bigint,closed bigint,moves jsonb)
JOIN market.positions p ON p.chain_no=$3::smallint AND p.variant_id=$4::integer
  AND p.position_ref=decode(h.position_ref,'hex')
JOIN wallet.wallets w ON w.address=decode($2,'hex') AND w.vm='evm' AND w.removed_at IS NULL
-- A principal has one open holding per position, so the ended ones are written first.
ORDER BY h.closed NULLS LAST,h.opened
ON CONFLICT(principal_id,position_id,opened_at) DO UPDATE
SET status='closed',closed_at=excluded.closed_at,revision=portfolio.holdings.revision+1
WHERE portfolio.holdings.status='open' AND excluded.status='closed'
