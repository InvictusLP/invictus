-- One bounded index range per pool. The newest observation at the swap, never
-- a later feed answer or today's price applied to historical turnover.
WITH pools AS (
 SELECT p.pool_id,p.chain_no,p.fee_kind,p.fee_ppb,a.vm='evm' AS follows_head,
   coalesce(a.equivalent_id,a.token_id)=x.quote_token_id AS quote0,
   p.token0_id,p.token1_id,a.decimals AS d0,b.decimals AS d1,
   CASE WHEN a.vm='evm' THEN coalesce(h.latest_time,last_trade.at) ELSE last_trade.at END AS stamp,
   coverage.start_at
 FROM market.pools p JOIN market.pairs x USING(pair_id)
 JOIN asset.tokens b ON b.token_id=p.token1_id
 JOIN asset.tokens a ON a.token_id=p.token0_id
 LEFT JOIN network.heads h ON h.chain_no=p.chain_no
 LEFT JOIN LATERAL (SELECT block_time AS at FROM market.swaps WHERE pool_id=p.pool_id
                    ORDER BY block_time DESC LIMIT 1) last_trade ON true
 LEFT JOIN LATERAL (
   SELECT starts_at AS start_at FROM market.candle_coverage c
   WHERE c.pool_id=p.pool_id AND c.resolution='1m' AND c.source='indexer' AND c.basis='swap'
     AND c.ends_at>=date_trunc('minute',last_trade.at) ORDER BY ends_at DESC LIMIT 1
 ) coverage ON true
 WHERE p.pool_id=ANY($1)
)
SELECT p.pool_id,p.follows_head,floor(extract(epoch FROM p.stamp)*1000)::bigint AS end_ms,
 floor(extract(epoch FROM p.start_at)*1000)::bigint AS start_ms,
 floor(extract(epoch FROM s.block_time)*1000)::bigint AS ms,
 CASE WHEN p.quote0 THEN s.amount0>0 ELSE s.amount1>0 END AS buy,
 trunc(CASE WHEN p.quote0 THEN abs(s.amount0)*a.price_usd*('1e'||(72-p.d0))::numeric
   ELSE abs(s.amount1)*b.price_usd*('1e'||(72-p.d1))::numeric END)::text AS amount,
 trunc(CASE WHEN s.amount0>0 AND s.amount1<0 THEN s.amount0*a.price_usd*('1e'||(72-p.d0))::numeric
   WHEN s.amount1>0 AND s.amount0<0 THEN s.amount1*b.price_usd*('1e'||(72-p.d1))::numeric END)::text AS input,
 coalesce(s.fee_ppb,CASE WHEN p.fee_kind='fixed' THEN p.fee_ppb END)::bigint AS fee,
 CASE WHEN s.amount0*s.amount1<0 THEN
   CASE WHEN p.quote0 THEN abs(s.amount0)::text ELSE abs(s.amount1)::text END END AS quote,
 CASE WHEN s.amount0*s.amount1<0 THEN
   CASE WHEN p.quote0 THEN abs(s.amount1)::text ELSE abs(s.amount0)::text END END AS base
FROM pools p LEFT JOIN LATERAL (
 SELECT * FROM market.swaps s WHERE s.pool_id=p.pool_id
 AND s.block_time>p.stamp-interval '48 hours' AND s.block_time<=p.stamp
 ORDER BY block_time DESC,block_number DESC,tx_index DESC,event_index DESC,event_ordinal DESC,tx_hash DESC LIMIT $2
) s ON true
LEFT JOIN LATERAL (
 SELECT price_usd,valid_until FROM asset.usd_observations
 WHERE token_id=p.token0_id AND observed_at<=s.block_time ORDER BY observed_at DESC LIMIT 1
) a ON a.valid_until>s.block_time
LEFT JOIN LATERAL (
 SELECT price_usd,valid_until FROM asset.usd_observations
 WHERE token_id=p.token1_id AND observed_at<=s.block_time ORDER BY observed_at DESC LIMIT 1
) b ON b.valid_until>s.block_time
ORDER BY p.pool_id,s.block_time DESC,s.block_number DESC,s.tx_index DESC,s.event_index DESC,s.event_ordinal DESC,s.tx_hash DESC
