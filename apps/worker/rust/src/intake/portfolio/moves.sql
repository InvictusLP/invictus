INSERT INTO portfolio.ledger(principal_id,holding_id,kind,token_id,amount,value_usd,value_state,chain_no,
  block_number,tx_hash,event_index,occurred_at)
SELECT w.principal_id,h.id,m.kind,CASE m.token WHEN 0 THEN pool.token0_id WHEN 1 THEN pool.token1_id
    ELSE (SELECT token_id FROM asset.tokens n WHERE n.chain_no=p.chain_no AND n.standard='native') END,
  m.amount,m.usd,CASE WHEN m.usd IS NULL THEN 'unavailable' ELSE 'exact' END,p.chain_no,m.block,decode(m.tx,'hex'),m.idx,
  to_timestamp(m.at_s)
FROM jsonb_to_recordset($1::text::jsonb) AS x(opened bigint,moves jsonb)
JOIN market.positions p ON p.position_id=$3::bigint
JOIN market.pools pool ON pool.pool_id=p.pool_id
JOIN wallet.wallets w ON w.address=decode($2,'hex') AND w.vm='evm' AND w.removed_at IS NULL
JOIN portfolio.holdings h ON h.position_id=p.position_id AND h.principal_id=w.principal_id
  AND h.opened_at=to_timestamp(x.opened)
CROSS JOIN LATERAL jsonb_to_recordset(x.moves)
  m(kind text,token int,amount numeric,usd numeric,block bigint,tx text,idx int,at_s bigint)
ON CONFLICT(holding_id,kind,token_id,tx_hash,event_index) WHERE tx_hash IS NOT NULL DO NOTHING
