-- A persisted swap proves a trade, not the absence of other trades in its bucket.
-- Fixed-point floor at 24 decimal places; never square via float or substitute fill price.
WITH pool AS MATERIALIZED (
  SELECT p.chain_no, p.pool_id, bt.symbol AS base, qt.symbol AS quote,
         bt.decimals::integer - qt.decimals::integer AS scale,
         (p.token0_id=c.base_token_id) AS forward
  FROM market.pools p
  JOIN network.chains ch ON ch.chain_no=p.chain_no AND ch.enabled
  JOIN market.pool_cards c ON (c.pool_id,c.chain_no)=(p.pool_id,p.chain_no)
  JOIN asset.tokens bt ON (bt.chain_no,bt.token_id)=(p.chain_no,c.base_token_id)
  JOIN asset.tokens qt ON (qt.chain_no,qt.token_id)=(p.chain_no,c.quote_token_id)
  WHERE p.pool_id=$1 AND ch.caip2='solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
    AND (c.base_token_id,c.quote_token_id) IN ((p.token0_id,p.token1_id),(p.token1_id,p.token0_id))
    AND bt.symbol IS NOT NULL AND qt.symbol IS NOT NULL
    AND bt.decimals BETWEEN 0 AND 255 AND qt.decimals BETWEEN 0 AND 255
), samples AS MATERIALIZED (
  SELECT extract(epoch FROM date_bin('1 min',s.block_time,'1970-01-01 UTC'::timestamptz))::bigint AS bucket,
    block_number,tx_index,event_index,
    CASE WHEN s.decoder_rev=$4 AND s.sqrt_price>0 THEN
         NULLIF(div(
           (CASE WHEN p.forward THEN s.sqrt_price*s.sqrt_price ELSE q96.square END)
             * power(10::numeric,24+greatest(p.scale,0)),
           (CASE WHEN p.forward THEN q96.square ELSE s.sqrt_price*s.sqrt_price END)
             * power(10::numeric,greatest(-p.scale,0))) * 0.000000000000000000000001::numeric, 0)
    END AS price
  FROM pool p JOIN market.swaps s USING (chain_no,pool_id)
  CROSS JOIN (VALUES (6277101735386680763835789423207666416102355444464034512896::numeric)) q96(square)
  WHERE s.block_time>=to_timestamp($2::bigint::double precision)
    AND s.block_time<to_timestamp($3::bigint::double precision)
  LIMIT 10001
), summary AS (
  SELECT bucket,
    count(price)=count(*) AND count(DISTINCT (block_number,tx_index,event_index))=count(*) AS valid,
    trim_scale((array_agg(price ORDER BY block_number,tx_index,event_index))[1])::text AS open,
    trim_scale(max(price))::text AS high,
    trim_scale(min(price))::text AS low,
    trim_scale((array_agg(price ORDER BY block_number DESC,tx_index DESC,event_index DESC))[1])::text AS close
  FROM samples GROUP BY bucket
)
SELECT jsonb_build_object(
    'base',p.base,'quote',p.quote,'count',(SELECT count(*) FROM samples),
    'buckets',COALESCE((SELECT jsonb_agg(to_jsonb(summary) ORDER BY bucket) FROM summary),'[]'::jsonb)
  )::text
FROM pool p
