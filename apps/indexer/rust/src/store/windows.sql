-- USD is rounded once, to 36 places. APR is a percentage, annualized
-- without compounding. Only observed holdings value the pool.
WITH page AS (
 SELECT j.*,p.chain_no,p.pool_model,
   coalesce(s.block_number,last_trade.block_number,p.created_block) AS height,
   coalesce(to_timestamp(j.ms::bigint/1000.0),s.block_time,p.created_on_chain_at) AS stamp,
   CASE WHEN p.pool_model<>'singleton' AND u.state='exact' AND v.state='exact' THEN
     round(s.reserve0*('1e-'||a.decimals)::numeric*u.price_usd+
           s.reserve1*('1e-'||b.decimals)::numeric*v.price_usd,36) END AS tvl,
   CASE WHEN j.previous AND r.block_time IS NOT NULL THEN
     round(r.reserve0*('1e-'||a.decimals)::numeric*ua.price_usd+
           r.reserve1*('1e-'||b.decimals)::numeric*ub.price_usd,36) END AS prior_tvl
 FROM jsonb_to_recordset($1::jsonb) j(pool_id bigint,frame text,seconds int,ms bigint,volume numeric,
    fees numeric,prior_volume numeric,prior_fees numeric,swaps int,buys int,prior_swaps int,prior_buys int,change numeric,previous boolean,gap text)
 JOIN market.pools p USING(pool_id) JOIN asset.tokens a ON a.token_id=p.token0_id
 JOIN asset.tokens b ON b.token_id=p.token1_id
 LEFT JOIN market.pool_state s USING(pool_id)
 LEFT JOIN asset.prices u ON u.token_id=a.token_id LEFT JOIN asset.prices v ON v.token_id=b.token_id
 LEFT JOIN LATERAL (SELECT block_number FROM market.swap_minutes WHERE pool_id=j.pool_id
                   ORDER BY starts_at DESC LIMIT 1) last_trade ON true
 CROSS JOIN LATERAL (SELECT date_trunc('minute',to_timestamp(j.ms/1000.0))+interval '1 minute'-j.seconds*interval '1 second' AS cut) edge
 LEFT JOIN LATERAL (
   SELECT * FROM market.pool_reserves WHERE pool_id=j.pool_id AND block_time<edge.cut
   ORDER BY block_number DESC,event_index DESC LIMIT 1
 ) r ON j.previous
 LEFT JOIN LATERAL (SELECT price_usd,valid_until FROM asset.usd_observations
   WHERE token_id=a.token_id AND observed_at<=edge.cut ORDER BY observed_at DESC LIMIT 1) ua ON ua.valid_until>edge.cut
 LEFT JOIN LATERAL (SELECT price_usd,valid_until FROM asset.usd_observations
   WHERE token_id=b.token_id AND observed_at<=edge.cut ORDER BY observed_at DESC LIMIT 1) ub ON ub.valid_until>edge.cut
), figures AS (
 SELECT *,round(fees*3153600000::numeric/nullif(seconds*tvl,0),18) AS apr,
          round(prior_fees*3153600000::numeric/nullif(seconds*prior_tvl,0),18) AS prior_apr
 FROM page WHERE height IS NOT NULL AND stamp IS NOT NULL
)
INSERT INTO market.pool_windows AS w(pool_id,timeframe,chain_no,price_change_pct,volume_usd,
 volume_prev_usd,fees_usd,fees_prev_usd,tvl_usd,tvl_prev_usd,fee_apr,fee_apr_prev,swaps,buys,
 gaps,sources,block_number,as_of)
SELECT pool_id,frame,chain_no,change,round(volume,36),round(prior_volume,36),round(fees,36),
 round(prior_fees,36),tvl,prior_tvl,apr,prior_apr,swaps,buys,
 jsonb_strip_nulls(jsonb_build_object(
 'swaps',gap,'buys',gap,'swaps_prev',CASE WHEN NOT previous THEN 'missing prior coverage' END,
 'volume_usd',CASE WHEN volume IS NULL THEN coalesce(gap,'missing quote observation or decimals') END,
 'fees_usd',CASE WHEN fees IS NULL THEN coalesce(gap,'missing volume or swap fee') END,
 'tvl_usd',CASE WHEN tvl IS NULL THEN CASE WHEN pool_model='singleton' THEN 'shared singleton holdings'
   ELSE 'missing pool balances, prices or decimals' END END,
 'fee_apr',CASE WHEN apr IS NULL THEN coalesce(gap,'missing fees or positive TVL') END,
 'price_change_pct',CASE WHEN change IS NULL THEN coalesce(gap,'missing opening or closing trade') END,
 'volume_prev_usd',CASE WHEN prior_volume IS NULL THEN 'missing prior coverage or price' END,
 'fees_prev_usd',CASE WHEN prior_fees IS NULL THEN 'missing prior volume or fee' END,
 'tvl_prev_usd',CASE WHEN prior_tvl IS NULL THEN 'missing historical holdings or prices' END,
 'fee_apr_prev',CASE WHEN prior_apr IS NULL THEN 'missing prior fees or positive TVL' END)),
 jsonb_strip_nulls(jsonb_build_object('volume','quote at trade','fees','input at trade',
  'starts_at',date_trunc('minute',stamp)+interval '1 minute'-seconds*interval '1 second',
  'price_change','trade close to close','swaps_prev',prior_swaps,'buys_prev',prior_buys)),height,stamp
FROM figures
ON CONFLICT(pool_id,timeframe) DO UPDATE SET
 (price_change_pct,volume_usd,volume_prev_usd,fees_usd,fees_prev_usd,tvl_usd,tvl_prev_usd,
  fee_apr,fee_apr_prev,swaps,buys,gaps,sources,block_number,as_of)=
 (excluded.price_change_pct,excluded.volume_usd,excluded.volume_prev_usd,excluded.fees_usd,
  excluded.fees_prev_usd,excluded.tvl_usd,excluded.tvl_prev_usd,excluded.fee_apr,excluded.fee_apr_prev,
  excluded.swaps,excluded.buys,excluded.gaps,excluded.sources,excluded.block_number,excluded.as_of)
WHERE w IS DISTINCT FROM excluded
