-- Value one keyset page. Factor each distinct endpoint once, with the same Q128 truncation per bit
-- and final Q96 ceiling as tickToSqrtPrice. Numeric div discards a remainder without decimal rounding.
WITH RECURSIVE page AS MATERIALIZED (
 SELECT h.id,h.principal_id,p.range_lower AS lo,p.range_upper AS hi,p.liquidity AS l,
   ps.sqrt_price AS price,ps.tick,ps.block_number,t0.decimals AS d0,t1.decimals AS d1,
   pr0.price_usd AS p0,pr1.price_usd AS p1,pr0.state AS s0,pr1.state AS s1
 FROM portfolio.holdings h JOIN market.positions p ON p.position_id=h.position_id
 JOIN market.pools pl ON pl.pool_id=p.pool_id
 JOIN dex.variants v ON v.variant_id=pl.variant_id AND v.family='tick' AND v.vm='evm' AND v.position_model='nft'
 JOIN market.pool_state ps ON ps.pool_id=pl.pool_id
 JOIN asset.tokens t0 ON t0.token_id=pl.token0_id JOIN asset.tokens t1 ON t1.token_id=pl.token1_id
 LEFT JOIN asset.prices pr0 ON pr0.token_id=pl.token0_id LEFT JOIN asset.prices pr1 ON pr1.token_id=pl.token1_id
 WHERE (v.slug<>'v4' OR pl.hook_id IS NULL)
   AND h.status='open' AND p.status='open' AND h.id>$1::text::uuid AND p.range_lower IS NOT NULL
   AND p.range_upper IS NOT NULL AND p.liquidity IS NOT NULL AND ps.sqrt_price IS NOT NULL AND ps.tick IS NOT NULL
 ORDER BY h.id LIMIT $2::integer
), constants AS (
 SELECT power(2::numeric,128) AS q128,power(2::numeric,96) AS q96,ARRAY[
  340265354078544963557816517032075149313,340248342086729790484326174814286782778,
  340214320654664324051920982716015181260,340146287995602323631171512101879684304,
  340010263488231146823593991679159461444,339738377640345403697157401104375502016,
  339195258003219555707034227454543997025,338111622100601834656805679988414885971,
  335954724994790223023589805789778977700,331682121138379247127172139078559817300,
  323299236684853023288211250268160618739,307163716377032989948697243942600083929,
  277268403626896220162999269216087595045,225923453940442621947126027127485391333,
  149997214084966997727330242082538205943,66119101136024775622716233608466517926,
  12847376061809297530290974190478138313,485053260817066172746253684029974020,
  691415978906521570653435304214168,1404880482679654955896180642
 ]::numeric[] AS factors
), ratios(t,i,r) AS (
 SELECT t,0,q128 FROM (SELECT lo AS t FROM page UNION SELECT hi FROM page) ticks,constants
 WHERE t BETWEEN -887272 AND 887272
 UNION ALL
 SELECT t,i+1,CASE WHEN (abs(t) & (1<<i))=0 THEN r ELSE div(r*factors[i+1],q128) END
 FROM ratios,constants WHERE i<20
), endpoints AS (
 SELECT t,div((CASE WHEN t>0 THEN div(power(2::numeric,256)-1,r) ELSE r END)+4294967295,4294967296) AS q
 FROM ratios WHERE i=20
), amounts AS (
 SELECT p.*,div(l*q96*(b.q-x.q),b.q*x.q) AS a0,div(l*(x.q-a.q),q96) AS a1
 FROM page p JOIN endpoints a ON a.t=p.lo JOIN endpoints b ON b.t=p.hi
 CROSS JOIN constants CROSS JOIN LATERAL (SELECT greatest(a.q,least(b.q,p.price)) AS q) x
 WHERE p.l>=0 AND p.l<q128 AND p.lo<p.hi
), priced AS (
 SELECT *,CASE WHEN (a0<>0 AND (d0 IS NULL OR p0 IS NULL OR s0 IS NULL OR s0 NOT IN ('exact','stale')))
     OR (a1<>0 AND (d1 IS NULL OR p1 IS NULL OR s1 IS NULL OR s1 NOT IN ('exact','stale'))) THEN 'unavailable'
   WHEN (a0<>0 AND s0='stale') OR (a1<>0 AND s1='stale') THEN 'stale' ELSE 'exact' END AS state
 FROM amounts
), valued AS (
 INSERT INTO portfolio.valuations
   (holding_id,principal_id,amount0,amount1,pool_tick,in_range,value_usd,value_state,block_number,as_of)
 SELECT id,principal_id,a0,a1,tick,lo<=tick AND tick<hi,
   CASE WHEN state='unavailable' THEN NULL ELSE
     a0 / 10::numeric ^ coalesce(d0,0)*coalesce(p0,0)+a1 / 10::numeric ^ coalesce(d1,0)*coalesce(p1,0) END,
   state,block_number,timestamptz 'epoch'+$3::bigint * interval '1 ms' FROM priced
 ON CONFLICT(holding_id) DO UPDATE SET amount0=excluded.amount0,amount1=excluded.amount1,
   pool_tick=excluded.pool_tick,in_range=excluded.in_range,value_usd=excluded.value_usd,
   value_state=excluded.value_state,block_number=excluded.block_number,as_of=excluded.as_of
 WHERE portfolio.valuations.block_number<=excluded.block_number AND portfolio.valuations.as_of<=excluded.as_of
 RETURNING 1
)
SELECT max(id::text),count(*),(SELECT count(*) FROM valued) FROM page
