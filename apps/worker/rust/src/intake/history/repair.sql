-- Six resolutions, sorted by chain revision within each bucket. PostgreSQL numeric div is integer division.
-- For each positive quote, round up at 36 places only after squaring and adjusting the token decimals.
WITH input AS (
  SELECT block_number,event_index,block_time,amount0,amount1,sqrt_price
  FROM market.swaps WHERE $7::text IS NULL AND pool_id=$1 AND block_time>=to_timestamp($2::bigint)
    AND block_time<to_timestamp($3::bigint)
  UNION ALL
  SELECT block_number,event_index,to_timestamp(at_s),amount0,amount1,sqrt_price
  FROM jsonb_to_recordset($7::text::jsonb) AS x(
    block_number bigint,event_index int,at_s bigint,amount0 numeric,amount1 numeric,sqrt_price numeric)
), prices AS (
  SELECT block_number,event_index,block_time,abs(amount0) AS v0,abs(amount1) AS v1,
    div(sqrt_price*sqrt_price*power(10::numeric,36+$5::integer-$6::integer)
        + power(2::numeric,192)-1,power(2::numeric,192)) * 1e-36::numeric AS price
  FROM input
), buckets AS (
  SELECT p.*,r.resolution,r.lower_tf,date_bin(r.span,p.block_time,timestamptz 'epoch') AS bucket
  FROM prices p CROSS JOIN (VALUES
    ('1m',interval '1 minute',true),('5m',interval '5 minutes',true),('15m',interval '15 minutes',true),
    ('30m',interval '30 minutes',true),('1h',interval '1 hour',false),('1d',interval '24 hours',false)
  ) r(resolution,span,lower_tf)
  WHERE NOT r.lower_tf OR p.block_time>=to_timestamp($4::bigint)
), ordered AS (
  SELECT *,first_value(price) OVER w AS opening,last_value(price) OVER w AS closing
  FROM buckets WINDOW w AS (PARTITION BY resolution,bucket ORDER BY block_number,event_index
    ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
), candles AS (
  SELECT $1::bigint AS pool_id,resolution,bucket,'swap' AS basis,'complete' AS coverage,
    min(opening) AS open,max(price) AS high,min(price) AS low,min(closing) AS close,
    sum(v0) AS volume0,sum(v1) AS volume1,'none' AS usd_coverage,count(*)::integer AS trades,lower_tf
  FROM ordered GROUP BY resolution,bucket,lower_tf
), ltf AS (
  INSERT INTO market.candles_ltf
    (pool_id,resolution,bucket,basis,coverage,open,high,low,close,volume0,volume1,usd_coverage,trades)
  SELECT pool_id,resolution,bucket,basis,coverage,open,high,low,close,volume0,volume1,usd_coverage,trades
  FROM candles WHERE lower_tf RETURNING 1
), htf AS (
  INSERT INTO market.candles_htf
    (pool_id,resolution,bucket,basis,coverage,open,high,low,close,volume0,volume1,usd_coverage,trades)
  SELECT pool_id,resolution,bucket,basis,coverage,open,high,low,close,volume0,volume1,usd_coverage,trades
  FROM candles WHERE NOT lower_tf RETURNING 1
)
SELECT (SELECT count(*) FROM ltf)+(SELECT count(*) FROM htf)
