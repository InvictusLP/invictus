-- At most 2880 indexed minutes per pool. Collapse disjoint spans between
-- frame edges before crossing the wire, at most ten rows per pool.
WITH pools AS (
 SELECT p.pool_id,a.vm='evm' AS follows_head,
   CASE WHEN a.vm='evm' THEN greatest(h.latest_time,trade.at) ELSE trade.at END AS stamp,
   coverage.starts_at
 FROM market.pools p JOIN asset.tokens a ON a.token_id=p.token0_id
 LEFT JOIN network.heads h ON h.chain_no=p.chain_no
 LEFT JOIN LATERAL (SELECT block_time AS at FROM market.swaps WHERE pool_id=p.pool_id
                    ORDER BY block_time DESC LIMIT 1) trade ON true
 LEFT JOIN LATERAL (SELECT last_at FROM market.swap_minutes WHERE pool_id=p.pool_id
                    ORDER BY starts_at DESC LIMIT 1) tip ON true
 -- The stored trades prove the coverage. Minutes that do not reach the last trade prove nothing.
 LEFT JOIN LATERAL (
   SELECT starts_at FROM market.candle_coverage c
   WHERE c.pool_id=p.pool_id AND c.resolution='1m' AND c.source='indexer' AND c.basis='swap'
     AND tip.last_at=trade.at AND c.ends_at>=date_trunc('minute',trade.at) ORDER BY ends_at DESC LIMIT 1
 ) coverage ON true
 WHERE p.pool_id=ANY($1)
)
SELECT p.pool_id,p.follows_head,floor(extract(epoch FROM p.stamp)*1000)::bigint AS end_ms,
 floor(extract(epoch FROM p.starts_at)*1000)::bigint AS start_ms,b.*
FROM pools p LEFT JOIN LATERAL (
 SELECT (extract(epoch FROM min(m.starts_at))*1000)::bigint AS ms,
   sum(m.swaps)::bigint AS swaps,sum(m.buys)::bigint AS buys,
   CASE WHEN max(m.missing_volume)=0 THEN trunc(sum(m.volume_usd)*1e72)::text END AS volume,
   CASE WHEN max(m.missing_fees)=0 THEN trunc(sum(m.fees_usd)*1e81)::text END AS fees,
   last(m.last_quote,m.starts_at)::text AS quote,last(m.last_base,m.starts_at)::text AS base
 FROM market.swap_minutes m WHERE m.pool_id=p.pool_id
 AND m.starts_at>date_trunc('minute',p.stamp)-interval '48 hours' AND m.starts_at<=p.stamp
 GROUP BY width_bucket(extract(epoch FROM date_trunc('minute',p.stamp)-m.starts_at)::bigint,$2::bigint[])
) b ON true ORDER BY p.pool_id,b.ms DESC
