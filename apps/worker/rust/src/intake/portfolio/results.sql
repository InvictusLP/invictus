-- The results of each holding, summed from its ledger. A sum with an amount that has no value is NULL, never the rest of
-- it. A closed holding's exit is what was withdrawn; realized is fees plus price effect, before gas, and net
-- is after it. An unknown fee leaves only the gas and the net result unknown.
WITH sums AS (
  SELECT h.id,h.status='closed' AS closed,
    CASE WHEN NOT x.received AND count(*) FILTER (WHERE l.kind IN ('open','add') AND l.value_usd IS NULL)=0
      THEN coalesce(sum(l.value_usd) FILTER (WHERE l.kind IN ('open','add')),0) END AS capital,
    CASE WHEN NOT x.given AND count(*) FILTER (WHERE l.kind='remove' AND l.value_usd IS NULL)=0
      THEN -coalesce(sum(l.value_usd) FILTER (WHERE l.kind='remove'),0) END AS withdrawn,
    CASE WHEN count(*) FILTER (WHERE l.kind='claim' AND l.value_usd IS NULL)=0
      THEN -coalesce(sum(l.value_usd) FILTER (WHERE l.kind='claim'),0) END AS fees,
    CASE WHEN NOT x.gas_unknown AND count(*) FILTER (WHERE l.kind='gas' AND l.value_usd IS NULL)=0
      THEN coalesce(sum(l.value_usd) FILTER (WHERE l.kind='gas'),0) END AS gas
  FROM jsonb_to_recordset($1::text::jsonb) AS x(opened bigint,received boolean,given boolean,gas_unknown boolean)
  JOIN wallet.wallets w ON w.address=decode($2,'hex') AND w.vm='evm' AND w.removed_at IS NULL
  JOIN portfolio.holdings h ON h.position_id=$3::bigint AND h.principal_id=w.principal_id
    AND h.opened_at=to_timestamp(x.opened)
  LEFT JOIN portfolio.ledger l ON l.holding_id=h.id
  GROUP BY h.id,h.status,x.received,x.given,x.gas_unknown
), results AS (
  SELECT id,capital,CASE WHEN closed THEN withdrawn END AS exit,fees,gas,
    CASE WHEN closed THEN withdrawn+fees-capital END AS realized,
    CASE WHEN closed THEN withdrawn+fees-capital-gas END AS net,
    capital IS NULL OR withdrawn IS NULL OR fees IS NULL AS partial
  FROM sums
)
UPDATE portfolio.holdings h SET capital_usd=r.capital,exit_usd=r.exit,fees_usd=r.fees,realized_usd=r.realized,
  gas_usd=r.gas,net_usd=r.net,  partial=r.partial,revision=h.revision+1
FROM results r WHERE h.id=r.id
  AND (h.capital_usd,h.exit_usd,h.fees_usd,h.realized_usd,h.gas_usd,h.net_usd,h.partial)
    IS DISTINCT FROM (r.capital,r.exit,r.fees,r.realized,r.gas,r.net,r.partial)
