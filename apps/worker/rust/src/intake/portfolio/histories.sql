-- Claim one followed position whose events are not all read: its content changed since they were, or a follower who
-- owns it has no open holding. Positions are stored for followed wallets only, so the scan is bounded by those.
WITH due AS (
  SELECT p.position_id,encode(p.position_ref,'hex') AS position_ref,ch.caip2,p.chain_no,p.variant_id::integer AS variant_id,
    encode(c.address,'hex') AS contract,p.block_number,p.revision
  FROM market.positions p
  JOIN market.pools pool ON pool.pool_id=p.pool_id
  JOIN network.chains ch ON ch.chain_no=p.chain_no AND ch.enabled AND ch.caip2=ANY($1::text[])
  JOIN dex.variants v ON v.variant_id=p.variant_id AND v.slug='v3'
  JOIN dex.protocols pr ON pr.protocol_id=v.protocol_id AND pr.slug='uniswap'
  JOIN dex.contracts c ON c.deployment_id=pool.deployment_id AND c.role='position_manager'
  LEFT JOIN market.position_histories h ON h.position_id=p.position_id
  WHERE (h.due_at IS NULL OR h.due_at<=now())
    -- Minted and burned before any read: both ends of its history look alike, so nothing between them can be found.
    AND (p.status='open' OR h.through_block>0) AND (
    (h.revision IS NULL OR h.revision<p.revision) AND (
      EXISTS (SELECT FROM wallet.wallets w WHERE w.vm='evm' AND w.address=p.owner AND w.removed_at IS NULL)
      OR EXISTS (SELECT FROM portfolio.holdings o WHERE o.position_id=p.position_id AND o.status='open'))
    OR p.status='open' AND EXISTS (
      SELECT FROM wallet.wallets w WHERE w.vm='evm' AND w.address=p.owner AND w.removed_at IS NULL
        AND NOT EXISTS (SELECT FROM portfolio.holdings o
          WHERE o.position_id=p.position_id AND o.principal_id=w.principal_id AND o.status='open')))
  ORDER BY h.due_at NULLS FIRST,p.position_id DESC LIMIT 1
), claimed AS (
  INSERT INTO market.position_histories AS h(position_id,attempts,due_at)
  SELECT position_id,1,now()+$2::integer*interval '1 second' FROM due
  ON CONFLICT(position_id) DO UPDATE SET attempts=h.attempts+1,due_at=excluded.due_at WHERE h.due_at<=now()
  RETURNING position_id,through_block,logs,attempts,due_at::text AS lease
)
SELECT to_jsonb(r)::text FROM (SELECT * FROM due JOIN claimed USING(position_id)) r
