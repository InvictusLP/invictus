-- $2 is null for an insert, otherwise the fork height. On rewind $1
-- contains only changes already removed by the current transaction.
WITH incoming AS (
 SELECT * FROM jsonb_populate_recordset(NULL::market.pool_depth_changes,$1::jsonb)
), inserted AS (
 INSERT INTO market.pool_depth_changes SELECT * FROM incoming WHERE $2::bigint IS NULL
 ON CONFLICT DO NOTHING RETURNING *
), changes AS (
 SELECT * FROM inserted UNION ALL SELECT * FROM incoming WHERE $2 IS NOT NULL
), touched AS (
 SELECT c.pool_id,coalesce($2*4294967296,greatest(max(d.revision),max(c.block_number*4294967296+c.event_index))) AS revision,
 bool_or(d.state='unavailable') AS unavailable,max(d.reason) AS reason
 FROM changes c LEFT JOIN market.pool_depth d USING(pool_id)
 WHERE $2 IS NULL OR d.pool_id IS NOT NULL GROUP BY c.pool_id
), entries AS (
 SELECT d.pool_id,p.tick,p.net FROM touched t JOIN market.pool_depth d USING(pool_id)
 CROSS JOIN LATERAL jsonb_to_recordset(d.points) p(tick integer,net numeric)
 UNION ALL
 SELECT c.pool_id,v.tick,CASE WHEN $2 IS NULL THEN v.net ELSE -v.net END
 FROM changes c CROSS JOIN LATERAL (VALUES(c.tick_lower,c.liquidity_delta),(c.tick_upper,-c.liquidity_delta)) v(tick,net)
), nets AS (
 SELECT pool_id,tick,sum(net)::text AS net FROM entries GROUP BY pool_id,tick HAVING sum(net)<>0
), folded AS (
 SELECT t.pool_id,t.revision,t.reason,
 coalesce(jsonb_agg(jsonb_build_object('tick',tick,'net',net) ORDER BY tick) FILTER(WHERE tick IS NOT NULL),'[]') AS points,
 coalesce(t.unavailable,false) OR coalesce(sum(46+length(net))+8>262144,false)
 OR coalesce(sum(19+length(tick::text)+length(net))+1>196608,false) AS too_large,
 bool_or(abs(net::numeric)>170141183460469231731687303715884105727) AS invalid
 FROM touched t LEFT JOIN nets USING(pool_id) GROUP BY t.pool_id,t.revision,t.unavailable,t.reason
), written AS (
 INSERT INTO market.pool_depth(pool_id,grid,block_number,revision,points,state,reason)
 SELECT pool_id,'ticks',revision/4294967296,revision,CASE WHEN too_large THEN '[]'::jsonb ELSE points END,
 CASE WHEN too_large THEN 'unavailable' ELSE 'exact' END,CASE WHEN too_large THEN coalesce(reason,'too-many-points') END
 FROM folded WHERE invalid IS NOT TRUE
 ON CONFLICT(pool_id) DO UPDATE SET grid='ticks',active_id=NULL,block_number=excluded.block_number,
 revision=excluded.revision,points=excluded.points,state=excluded.state,reason=excluded.reason
)
SELECT NOT EXISTS(SELECT 1 FROM folded WHERE invalid)
