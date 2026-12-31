-- Every stored frame of one chain against its raw swaps. The session names it: SET handover.chain = '<chain_no>'.
--   match        the frame equals the swaps
--   unavailable  the frame states no count, so nothing wrong is shown
--   pending      the frame does not match yet, and the pool still owes a rebuild or a refresh
--   missing      the pool has swaps and no such frame
--   expired      the frame reads further back than raw swaps are kept, so it cannot be compared
--   differs      the frame is wrong
SET statement_timeout = '10min';
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM market.pool_due WHERE chain_no=current_setting('handover.chain')::smallint) THEN
    RAISE EXCEPTION 'chain % has no pools, nothing was checked',current_setting('handover.chain');
  END IF;
END $$;
WITH frames(timeframe,width) AS (
 VALUES ('5m',interval '5 minutes'),('15m',interval '15 minutes'),('30m',interval '30 minutes'),
   ('1h',interval '1 hour'),('4h',interval '4 hours'),('1d',interval '1 day')
), stored AS (
 SELECT q.pool_id,f.timeframe,w.as_of,w.swaps,w.buys,w.volume_usd,w.fees_usd,w.volume_prev_usd,w.fees_prev_usd,
   w.price_change_pct,(w.sources->>'swaps_prev')::bigint AS swaps_prev,
   q.rebuild_from_at IS NOT NULL AS rebuilding,
   q.rebuild_from_at IS NOT NULL OR q.revalue<>'{}' OR coalesce(q.window_at<=now(),false) AS due,
   date_trunc('minute',w.as_of)+interval '1 minute'-f.width AS opens,
   date_trunc('minute',w.as_of)+interval '1 minute'-2*f.width AS previous,
   -- The opening price is the last trade before the frame, up to 48 hours back.
   date_trunc('minute',w.as_of)+interval '1 minute'-interval '48 hours' AS reads_from
 FROM market.pool_due q CROSS JOIN frames f
 LEFT JOIN market.pool_windows w ON w.pool_id=q.pool_id AND w.timeframe=f.timeframe
 WHERE q.chain_no=current_setting('handover.chain')::smallint
   AND (w.pool_id IS NOT NULL OR EXISTS (SELECT FROM market.swaps WHERE pool_id=q.pool_id))
), raw AS MATERIALIZED (
 SELECT r.pool_id,r.as_of,s.block_time,
   row_number() OVER (PARTITION BY r.pool_id,r.as_of ORDER BY
     s.block_time,s.block_number,s.tx_index,s.event_index,s.event_ordinal,s.tx_hash) AS seq,
   CASE WHEN side.quote0 THEN s.amount0>0 ELSE s.amount1>0 END AS buy,
   CASE WHEN s.amount0*s.amount1<0 THEN abs(CASE WHEN side.quote0 THEN s.amount0 ELSE s.amount1 END) END AS quote,
   CASE WHEN s.amount0*s.amount1<0 THEN abs(CASE WHEN side.quote0 THEN s.amount1 ELSE s.amount0 END) END AS base,
   CASE WHEN s.amount0*s.amount1<0 THEN CASE WHEN side.quote0
     THEN abs(s.amount0)*u.price_usd*('1e-'||a.decimals)::numeric
     ELSE abs(s.amount1)*v.price_usd*('1e-'||b.decimals)::numeric END END AS volume,
   CASE WHEN s.amount0>0 AND s.amount1<0 THEN s.amount0*u.price_usd*('1e-'||a.decimals)::numeric
     WHEN s.amount1>0 AND s.amount0<0 THEN s.amount1*v.price_usd*('1e-'||b.decimals)::numeric END
     *coalesce(s.fee_ppb,CASE WHEN p.fee_kind='fixed' THEN p.fee_ppb END)*1e-9 AS fee
 FROM (SELECT DISTINCT pool_id,as_of FROM stored WHERE swaps IS NOT NULL) r
 JOIN market.swaps s ON s.pool_id=r.pool_id AND s.block_time<=r.as_of
   AND s.block_time>=date_trunc('minute',r.as_of)+interval '1 minute'-interval '48 hours'
 JOIN market.pools p ON p.pool_id=r.pool_id JOIN market.pairs x USING(pair_id)
 JOIN asset.tokens a ON a.token_id=p.token0_id JOIN asset.tokens b ON b.token_id=p.token1_id
 CROSS JOIN LATERAL (SELECT coalesce(a.equivalent_id,a.token_id)=x.quote_token_id AS quote0) side
 LEFT JOIN LATERAL (SELECT price_usd,valid_until FROM asset.usd_observations
   WHERE token_id=p.token0_id AND observed_at<=s.block_time ORDER BY observed_at DESC LIMIT 1) u
   ON u.valid_until>s.block_time
 LEFT JOIN LATERAL (SELECT price_usd,valid_until FROM asset.usd_observations
   WHERE token_id=p.token1_id AND observed_at<=s.block_time ORDER BY observed_at DESC LIMIT 1) v
   ON v.valid_until>s.block_time
), sums AS (
 SELECT f.pool_id,f.timeframe,
   count(r.seq) FILTER (WHERE r.block_time>=f.opens) AS swaps,
   count(r.seq) FILTER (WHERE r.block_time>=f.opens AND r.buy) AS buys,
   count(r.volume) FILTER (WHERE r.block_time>=f.opens) AS valued,
   count(r.fee) FILTER (WHERE r.block_time>=f.opens) AS charged,
   coalesce(sum(r.volume) FILTER (WHERE r.block_time>=f.opens),0) AS volume,
   coalesce(sum(r.fee) FILTER (WHERE r.block_time>=f.opens),0) AS fees,
   count(r.seq) FILTER (WHERE r.block_time<f.opens AND r.block_time>=f.previous) AS swaps_prev,
   count(r.volume) FILTER (WHERE r.block_time<f.opens AND r.block_time>=f.previous) AS valued_prev,
   count(r.fee) FILTER (WHERE r.block_time<f.opens AND r.block_time>=f.previous) AS charged_prev,
   coalesce(sum(r.volume) FILTER (WHERE r.block_time<f.opens AND r.block_time>=f.previous),0) AS volume_prev,
   coalesce(sum(r.fee) FILTER (WHERE r.block_time<f.opens AND r.block_time>=f.previous),0) AS fees_prev,
   max(r.seq) FILTER (WHERE r.block_time>=f.opens) AS closing,
   max(r.seq) FILTER (WHERE r.block_time<f.opens) AS opening
 FROM stored f LEFT JOIN raw r ON r.pool_id=f.pool_id AND r.as_of=f.as_of WHERE f.swaps IS NOT NULL
 GROUP BY f.pool_id,f.timeframe
), checked AS (
 SELECT f.pool_id,f.timeframe,CASE
   WHEN f.as_of IS NULL THEN CASE WHEN f.due THEN 'pending' ELSE 'missing' END
   WHEN f.swaps IS NULL THEN CASE WHEN f.rebuilding THEN 'pending' ELSE 'unavailable' END
   WHEN (f.swaps,f.buys) IS NOT DISTINCT FROM (t.swaps,t.buys)
     AND f.volume_usd IS NOT DISTINCT FROM CASE WHEN t.valued=t.swaps THEN round(t.volume,36) END
     AND f.fees_usd IS NOT DISTINCT FROM CASE WHEN t.charged=t.swaps THEN round(t.fees,36) END
     -- A frame without coverage before it states no previous figures.
     AND (f.swaps_prev IS NULL AND f.volume_prev_usd IS NULL AND f.fees_prev_usd IS NULL
       OR f.swaps_prev IS NOT DISTINCT FROM t.swaps_prev
       AND f.volume_prev_usd IS NOT DISTINCT FROM CASE WHEN t.valued_prev=t.swaps_prev THEN round(t.volume_prev,36) END
       AND f.fees_prev_usd IS NOT DISTINCT FROM CASE WHEN t.charged_prev=t.swaps_prev THEN round(t.fees_prev,36) END)
     AND f.price_change_pct IS NOT DISTINCT FROM
       div((c.quote*o.base-o.quote*c.base)*1e20,o.quote*c.base)*1e-18
     THEN 'match'
   WHEN f.due THEN 'pending'
   -- Retention cannot have removed anything newer than 30 days, however young the oldest chunk is.
   WHEN f.reads_from<now()-interval '30 days' AND f.reads_from<(SELECT min(range_start) FROM timescaledb_information.chunks
     WHERE hypertable_schema='market' AND hypertable_name='swaps' AND range_end>now()-interval '30 days') THEN 'expired'
   ELSE 'differs' END AS status
 FROM stored f LEFT JOIN sums t USING(pool_id,timeframe)
 LEFT JOIN raw c ON c.pool_id=f.pool_id AND c.as_of=f.as_of AND c.seq=t.closing
 LEFT JOIN raw o ON o.pool_id=f.pool_id AND o.as_of=f.as_of AND o.seq=t.opening
)
SELECT status,count(*)::int AS frames,count(DISTINCT pool_id)::int AS pools,
  (array_agg(DISTINCT pool_id ORDER BY pool_id))[1:10]::text AS first_pools
FROM checked GROUP BY status ORDER BY status;
-- The time and the next transaction, which tell the cards built before this check from later ones.
SELECT now()||'/'||pg_snapshot_xmax(pg_current_snapshot()) AS checked;
