-- A key is one canonical minute touched by a swap, rollback, or historical price correction.
-- Hold the pool deadline lock through replacement. No per-trade rounding.
WITH keys AS (
 SELECT id AS pool_id,to_timestamp(at_s) AS starts_at FROM unnest($1::bigint[],$2::bigint[]) k(id,at_s)
), events AS (
 SELECT k.*,s.block_time,s.block_number,
   row_number() OVER (PARTITION BY k.pool_id,k.starts_at ORDER BY
     s.block_time,s.block_number,s.tx_index,s.event_index,s.event_ordinal,s.tx_hash) AS seq,
   CASE WHEN side.quote0 THEN s.amount0>0 ELSE s.amount1>0 END AS buy,
   CASE WHEN s.amount0*s.amount1<0 THEN abs(CASE WHEN side.quote0 THEN s.amount0 ELSE s.amount1 END) END AS quote,
   CASE WHEN s.amount0*s.amount1<0 THEN abs(CASE WHEN side.quote0 THEN s.amount1 ELSE s.amount0 END) END AS base,
   CASE WHEN side.quote0 THEN u.price_usd*('1e-'||a.decimals)::numeric
     ELSE v.price_usd*('1e-'||b.decimals)::numeric END AS unit_price,
   CASE WHEN s.amount0>0 AND s.amount1<0 THEN s.amount0*u.price_usd*('1e-'||a.decimals)::numeric
     WHEN s.amount1>0 AND s.amount0<0 THEN s.amount1*v.price_usd*('1e-'||b.decimals)::numeric END
     *coalesce(s.fee_ppb,CASE WHEN p.fee_kind='fixed' THEN p.fee_ppb END)*1e-9 AS fee
 FROM keys k JOIN market.swaps s ON s.pool_id=k.pool_id AND s.block_time>=k.starts_at
     AND s.block_time<k.starts_at+interval '1 minute'
 JOIN market.pools p ON p.pool_id=k.pool_id JOIN market.pairs x USING(pair_id)
 JOIN asset.tokens a ON a.token_id=p.token0_id JOIN asset.tokens b ON b.token_id=p.token1_id
 CROSS JOIN LATERAL (SELECT coalesce(a.equivalent_id,a.token_id)=x.quote_token_id AS quote0) side
 LEFT JOIN LATERAL (SELECT price_usd,valid_until FROM asset.usd_observations
   WHERE token_id=p.token0_id AND observed_at<=s.block_time ORDER BY observed_at DESC LIMIT 1) u
   ON u.valid_until>s.block_time
 LEFT JOIN LATERAL (SELECT price_usd,valid_until FROM asset.usd_observations
   WHERE token_id=p.token1_id AND observed_at<=s.block_time ORDER BY observed_at DESC LIMIT 1) v
   ON v.valid_until>s.block_time
)
INSERT INTO market.swap_minutes AS m(pool_id,starts_at,first_at,last_at,block_number,swaps,buys,
 missing_volume,missing_fees,volume_usd,fees_usd,first_quote,first_base,last_quote,last_base)
SELECT pool_id,starts_at,min(block_time),max(block_time),last(block_number,seq),count(*),
 count(*) FILTER (WHERE buy),count(*)-count(quote*unit_price),count(*)-count(fee),
 CASE WHEN count(quote*unit_price)=count(*) THEN sum(quote*unit_price) END,
 CASE WHEN count(fee)=count(*) THEN sum(fee) END,
 first(quote,seq),first(base,seq),last(quote,seq),last(base,seq)
FROM events GROUP BY pool_id,starts_at
ON CONFLICT (pool_id,starts_at) DO UPDATE SET
 (first_at,last_at,block_number,swaps,buys,missing_volume,missing_fees,volume_usd,fees_usd,
 first_quote,first_base,last_quote,last_base)=
 (excluded.first_at,excluded.last_at,excluded.block_number,excluded.swaps,excluded.buys,
 excluded.missing_volume,excluded.missing_fees,excluded.volume_usd,excluded.fees_usd,
 excluded.first_quote,excluded.first_base,excluded.last_quote,excluded.last_base)
WHERE m IS DISTINCT FROM excluded
