INSERT INTO market.positions AS p(chain_no,variant_id,position_model,pool_id,position_ref,owner,operator,
 range_lower,range_upper,liquidity,state,status,block_number)
SELECT pool.chain_no,pool.variant_id,v.position_model,pool.pool_id,j.id,j.owner,j.operator,
 j.lower,j.upper,j.liquidity,j.state,'open',$4
FROM jsonb_to_recordset($3::jsonb) j(id bytea,pool bytea,owner bytea,operator bytea,lower integer,upper integer,
 liquidity numeric,state jsonb)
JOIN market.pools pool ON pool.chain_no=$1 AND pool.deployment_id=$2 AND pool.pool_ref=j.pool
JOIN dex.variants v ON v.variant_id=pool.variant_id
ORDER BY pool.pool_id,j.id
ON CONFLICT(pool_id,position_ref) DO UPDATE SET owner=excluded.owner,operator=excluded.operator,
 liquidity=excluded.liquidity,state=excluded.state,block_number=excluded.block_number,
 -- Fees accrue without an event, so they are no change of the position.
 revision=p.revision+((p.owner,p.operator,p.liquidity,p.state-'unclaimed')
  IS DISTINCT FROM (excluded.owner,excluded.operator,excluded.liquidity,excluded.state-'unclaimed'))::integer
WHERE p.block_number<excluded.block_number AND p.status='open'
