-- Keep the pair's chosen quote even when the pool holds its wrapper.
WITH oriented AS (
 SELECT p.*,v.protocol_id, CASE WHEN x.quote_token_id=coalesce(a.equivalent_id,a.token_id)
    THEN p.token1_id ELSE p.token0_id END AS base_id
 FROM market.pools p JOIN dex.variants v USING(variant_id) JOIN market.pairs x USING(pair_id)
 JOIN asset.tokens a ON a.token_id=p.token0_id WHERE p.pool_id=ANY($1)
), inputs AS (
 SELECT p.*,b.launchpad_id,b.created_on_chain_at AS token_time,
   CASE WHEN bp.state='exact' THEN bp.price_usd END AS usd,
   least(floor(extract(epoch FROM bp.observed_at))::bigint,
     CASE WHEN bp.routes->>'asOf' ~ '^[0-9]{1,16}$' THEN (bp.routes->>'asOf')::bigint END) AS price_at,
   floor(extract(epoch FROM supply.valid_until))::bigint AS supply_until,
   coalesce(bp.reason,bp.state,'no price observation') AS price_gap,
   CASE WHEN bp.state='exact' AND b.decimals IS NOT NULL AND supply.valid_until>now() THEN
     bp.total_supply * ('1e-'||b.decimals)::numeric * bp.price_usd END AS valuation,
   coalesce(s.fee_ppb,p.fee_ppb) AS current_fee,
   CASE WHEN s.liquidity>0 OR (s.reserve0>0 AND s.reserve1>0) THEN 'active' ELSE 'none' END AS activity,
   h.volume_usd,d.fee_apr,h.tvl_usd,h.gaps AS hour_gaps,d.gaps AS day_gaps,
   greatest(p.created_on_chain_at,p.created_at,s.block_time,bp.observed_at,h.as_of,d.as_of) AS stamp
 FROM oriented p JOIN asset.tokens b ON b.token_id=p.base_id
 LEFT JOIN asset.prices bp ON bp.token_id=p.base_id
 LEFT JOIN asset.supply_due supply ON supply.token_id=p.base_id
 LEFT JOIN market.pool_state s USING(pool_id)
 LEFT JOIN market.pool_windows h ON h.pool_id=p.pool_id AND h.timeframe='1h'
 LEFT JOIN market.pool_windows d ON d.pool_id=p.pool_id AND d.timeframe='1d'
), figures AS (
 SELECT i.*,CASE WHEN length(usd36::text)<=80 AND (usd36<>0 OR valuation=0) THEN usd36 END AS fdv
 FROM inputs i CROSS JOIN LATERAL (SELECT trim_scale(round(valuation,36)) AS usd36) rounded
)
INSERT INTO market.pool_cards AS c(pool_id,chain_no,protocol_id,variant_id,base_token_id,quote_token_id,
 fee_ppb,spacing,launchpad_id,has_hook,tags,pool_created_at,token_created_at,price_usd,fdv_usd,
 tvl_usd,volume_1h_usd,fee_apr_1d,liquidity,trading_starts_at,sources,gaps,as_of)
SELECT pool_id,chain_no,protocol_id,variant_id,base_id,CASE WHEN base_id=token0_id THEN token1_id ELSE token0_id END,
 current_fee,coalesce(tick_spacing,bin_step),launchpad_id,hook_id IS NOT NULL,
 CASE WHEN fee_kind='dynamic' THEN ARRAY['dynamic-fee'] ELSE '{}' END,
 created_on_chain_at,token_time,usd,fdv,tvl_usd,volume_usd,fee_apr,activity,trading_starts_at,
 jsonb_strip_nulls(jsonb_build_object('price_at',price_at,'supply_until',supply_until)),
 jsonb_strip_nulls(jsonb_build_object('price_usd',CASE WHEN usd IS NULL THEN price_gap END,
 'market_cap_usd','no reviewed circulating supply','circulating_pct','no reviewed circulating supply',
 'fdv_usd',CASE WHEN valuation IS NULL THEN 'missing price, decimals or supply'
                WHEN fdv IS NULL THEN 'valuation outside the supported precision' END,
 'tvl_usd',CASE WHEN tvl_usd IS NULL THEN coalesce(hour_gaps->>'tvl_usd','no measured holdings') END,
 'volume_1h_usd',CASE WHEN volume_usd IS NULL THEN coalesce(hour_gaps->>'volume_usd','no complete hour') END,
 'fee_apr_1d',CASE WHEN fee_apr IS NULL THEN coalesce(day_gaps->>'fee_apr','no complete day') END)),stamp
FROM figures
ON CONFLICT(pool_id) DO UPDATE SET
 (base_token_id,quote_token_id,fee_ppb,spacing,launchpad_id,has_hook,tags,pool_created_at,token_created_at,
  price_usd,fdv_usd,tvl_usd,volume_1h_usd,fee_apr_1d,liquidity,trading_starts_at,market_cap_usd,circulating_pct,sources,gaps,as_of)=
 (excluded.base_token_id,excluded.quote_token_id,excluded.fee_ppb,excluded.spacing,excluded.launchpad_id,
  excluded.has_hook,excluded.tags,excluded.pool_created_at,excluded.token_created_at,excluded.price_usd,
  excluded.fdv_usd,excluded.tvl_usd,excluded.volume_1h_usd,excluded.fee_apr_1d,excluded.liquidity,
  excluded.trading_starts_at,excluded.market_cap_usd,excluded.circulating_pct,excluded.sources,excluded.gaps,excluded.as_of)
WHERE c IS DISTINCT FROM excluded
