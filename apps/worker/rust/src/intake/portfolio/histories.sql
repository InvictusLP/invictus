-- Claim one followed position whose events are not all read: its content changed since they were, or a follower who
-- owns it has no open holding (or, once it is empty, no holding). Positions are stored for followed wallets only, so the scan is bounded by those.
WITH due AS (
  SELECT p.position_id,encode(p.position_ref,'hex') AS position_ref,ch.caip2,encode(c.address,'hex') AS contract,
    CASE WHEN v.slug='v4' THEN jsonb_build_object('view',encode(s.address,'hex'),
      'manager',encode(m.address,'hex'),'range',jsonb_build_array(p.range_lower,p.range_upper)) END AS v4,
    encode(pool.pool_ref,'hex') AS pool,jsonb_build_array(t0.decimals,t1.decimals,n.decimals) AS decimals,
    jsonb_build_array(g0.slug,g1.slug,gn.slug) AS slugs,p.block_number,p.revision
  FROM market.positions p
  JOIN market.pools pool ON pool.pool_id=p.pool_id
  JOIN network.chains ch ON ch.chain_no=p.chain_no AND ch.enabled AND ch.caip2=ANY($1::text[])
  JOIN dex.variants v ON v.variant_id=p.variant_id
  JOIN dex.protocols pr ON pr.protocol_id=v.protocol_id
    AND (pr.slug,v.slug) IN (('uniswap','v4'),('uniswap','v3'),('pancake','v3'),('aerodrome','slipstream'),('velodrome','slipstream'))
  JOIN dex.contracts c ON c.deployment_id=pool.deployment_id AND c.role='position_manager'
  LEFT JOIN dex.contracts s ON s.deployment_id=pool.deployment_id AND s.role='state_view'
  LEFT JOIN dex.contracts m ON m.deployment_id=pool.deployment_id AND m.role='pool_manager'
  -- A wrapped coin is worth its coin. Only a canonical token shares its group's feed.
  JOIN asset.tokens t0 ON t0.token_id=pool.token0_id
  JOIN asset.tokens t1 ON t1.token_id=pool.token1_id
  LEFT JOIN asset.tokens e0 ON e0.token_id=coalesce(t0.equivalent_id,t0.token_id) AND e0.issuance='canonical'
  LEFT JOIN asset.tokens e1 ON e1.token_id=coalesce(t1.equivalent_id,t1.token_id) AND e1.issuance='canonical'
  JOIN asset.tokens n ON n.chain_no=p.chain_no AND n.standard='native'
  LEFT JOIN asset.groups gn ON gn.group_id=n.group_id AND n.issuance='canonical'
  LEFT JOIN asset.groups g0 ON g0.group_id=e0.group_id
  LEFT JOIN asset.groups g1 ON g1.group_id=e1.group_id
  LEFT JOIN market.position_histories h ON h.position_id=p.position_id
  WHERE (v.slug<>'v4' OR (s.address IS NOT NULL AND m.address IS NOT NULL AND pool.hook_id IS NULL))
    AND (h.due_at IS NULL OR h.due_at<=now())
    -- Minted and burned before any read: both ends of its history look alike, so nothing between them can be found.
    AND (p.status='open' OR h.through_block>0) AND (
    (h.revision IS NULL OR h.revision<p.revision) AND (
      EXISTS (SELECT FROM wallet.wallets w WHERE w.vm='evm' AND w.address=p.owner AND w.removed_at IS NULL)
      OR EXISTS (SELECT FROM portfolio.holdings o WHERE o.position_id=p.position_id AND o.status='open'))
    OR p.status='open' AND EXISTS (
      SELECT FROM wallet.wallets w WHERE w.vm='evm' AND w.address=p.owner AND w.removed_at IS NULL
        AND NOT EXISTS (SELECT FROM portfolio.holdings o WHERE o.position_id=p.position_id
          AND o.principal_id=w.principal_id AND (o.status='open' OR p.liquidity=0))))
  ORDER BY h.due_at NULLS FIRST,p.position_id DESC LIMIT 1
), claimed AS (
  INSERT INTO market.position_histories AS h(position_id,attempts,due_at)
  SELECT position_id,1,now()+$2::integer*interval '1 second' FROM due
  ON CONFLICT(position_id) DO UPDATE SET attempts=h.attempts+1,due_at=excluded.due_at WHERE h.due_at<=now()
  RETURNING position_id,through_block,logs,attempts,due_at::text AS lease
)
SELECT to_jsonb(r)::text FROM (SELECT * FROM due JOIN claimed USING(position_id)) r
