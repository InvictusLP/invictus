-- The results by UTC day of closing and in all, per chain and over every chain, of the principals with these addresses:
-- rebuilt from their holdings, O(their holdings). A sum over a result that is not known is NULL. A total is partial, too,
-- while a position one of their wallets owns has no history yet: it may hold a result that is not counted.
WITH owners AS (
  SELECT DISTINCT principal_id FROM wallet.wallets
  WHERE vm='evm' AND removed_at IS NULL AND address IN (SELECT decode(a,'hex') FROM unnest($1::text[]) a)
), held AS (
  SELECT h.principal_id,p.chain_no,h.status='closed' AS closed,(h.closed_at AT TIME ZONE 'UTC')::date AS day,
    h.capital_usd,h.realized_usd,h.net_usd,h.fees_usd,h.capital_usd+h.exit_usd AS volume_usd,h.partial
  FROM owners JOIN portfolio.holdings h USING(principal_id) JOIN market.positions p USING(position_id)
), days AS (
  INSERT INTO portfolio.days AS o(principal_id,chain_no,day,realized_usd,profit_usd,loss_usd,fees_usd,volume_usd,
    closed,wins,partial)
  SELECT principal_id,chain_no,day,
    CASE WHEN count(realized_usd)=count(*) THEN sum(realized_usd) END,
    CASE WHEN count(realized_usd)=count(*) THEN sum(greatest(realized_usd,0)) END,
    CASE WHEN count(realized_usd)=count(*) THEN sum(least(realized_usd,0)) END,
    CASE WHEN count(fees_usd)=count(*) THEN sum(fees_usd) END,
    CASE WHEN count(volume_usd)=count(*) THEN sum(volume_usd) END,
    count(*),count(*) FILTER (WHERE net_usd>0),bool_or(partial)
  FROM held WHERE closed GROUP BY GROUPING SETS ((principal_id,day,chain_no),(principal_id,day))
  ON CONFLICT(principal_id,chain_no,day) DO UPDATE SET realized_usd=excluded.realized_usd,
    profit_usd=excluded.profit_usd,loss_usd=excluded.loss_usd,fees_usd=excluded.fees_usd,
    volume_usd=excluded.volume_usd,closed=excluded.closed,wins=excluded.wins,partial=excluded.partial
  WHERE (o.realized_usd,o.profit_usd,o.loss_usd,o.fees_usd,o.volume_usd,o.closed,o.wins,o.partial) IS DISTINCT FROM
    (excluded.realized_usd,excluded.profit_usd,excluded.loss_usd,excluded.fees_usd,excluded.volume_usd,
     excluded.closed,excluded.wins,excluded.partial)
), unread AS (
  SELECT DISTINCT w.principal_id,p.chain_no
  FROM owners JOIN wallet.wallets w USING(principal_id)
  JOIN network.chains c ON c.vm=w.vm
  JOIN market.positions p ON p.owner=w.address AND p.chain_no=c.chain_no
  LEFT JOIN market.position_histories r USING(position_id)
  WHERE w.removed_at IS NULL AND coalesce(r.through_block,0)=0
), parts AS (
  -- An open holding has no result yet, and a chain where every one is open has a measured total of zero.
  SELECT principal_id,chain_no,closed,capital_usd,realized_usd,net_usd,fees_usd,volume_usd,partial AND closed AS partial
  FROM held
  UNION ALL SELECT principal_id,chain_no,false,NULL,NULL,NULL,NULL,NULL,true FROM unread
)
INSERT INTO portfolio.totals(principal_id,chain_no,capital_usd,realized_usd,net_usd,fees_usd,volume_usd,closed,wins,
  partial,as_of)
SELECT principal_id,chain_no,
  CASE WHEN count(capital_usd) FILTER (WHERE closed)=count(*) FILTER (WHERE closed)
    THEN coalesce(sum(capital_usd) FILTER (WHERE closed),0) END,
  CASE WHEN count(realized_usd)=count(*) FILTER (WHERE closed) THEN coalesce(sum(realized_usd),0) END,
  CASE WHEN count(net_usd)=count(*) FILTER (WHERE closed) THEN coalesce(sum(net_usd),0) END,
  CASE WHEN count(fees_usd) FILTER (WHERE closed)=count(*) FILTER (WHERE closed)
    THEN coalesce(sum(fees_usd) FILTER (WHERE closed),0) END,
  CASE WHEN count(volume_usd) FILTER (WHERE closed)=count(*) FILTER (WHERE closed)
    THEN coalesce(sum(volume_usd) FILTER (WHERE closed),0) END,
  count(*) FILTER (WHERE closed),count(*) FILTER (WHERE net_usd>0),bool_or(partial),now()
FROM parts GROUP BY GROUPING SETS ((principal_id,chain_no),(principal_id))
ON CONFLICT(principal_id,chain_no) DO UPDATE SET capital_usd=excluded.capital_usd,realized_usd=excluded.realized_usd,
  net_usd=excluded.net_usd,fees_usd=excluded.fees_usd,volume_usd=excluded.volume_usd,closed=excluded.closed,
  wins=excluded.wins,partial=excluded.partial,as_of=excluded.as_of
