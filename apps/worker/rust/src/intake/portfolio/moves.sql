INSERT INTO portfolio.ledger(principal_id,holding_id,kind,token_id,amount,value_usd,value_state,chain_no,
  block_number,tx_hash,event_index,occurred_at)
SELECT w.principal_id,h.id,m.kind,CASE WHEN m.token=0 THEN pool.token0_id ELSE pool.token1_id END,
  m.amount,NULL,'unavailable',$3::smallint,m.block,decode(m.tx,'hex'),m.idx,to_timestamp(m.at_s)
FROM jsonb_to_recordset($1::text::jsonb) AS x(position_ref text,opened bigint,moves jsonb)
JOIN market.positions p ON p.chain_no=$3::smallint AND p.variant_id=$4::integer
  AND p.position_ref=decode(x.position_ref,'hex')
JOIN market.pools pool ON pool.pool_id=p.pool_id
JOIN wallet.wallets w ON w.address=decode($2,'hex') AND w.vm='evm' AND w.removed_at IS NULL
JOIN portfolio.holdings h ON h.position_id=p.position_id AND h.principal_id=w.principal_id
  AND h.opened_at=to_timestamp(x.opened)
CROSS JOIN LATERAL jsonb_to_recordset(x.moves) m(kind text,token int,amount numeric,block bigint,tx text,idx int,at_s bigint)
ON CONFLICT(holding_id,kind,token_id,tx_hash,event_index) WHERE tx_hash IS NOT NULL DO NOTHING
