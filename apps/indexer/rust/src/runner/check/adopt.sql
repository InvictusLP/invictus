WITH pools AS (
 SELECT p.pool_id,p.family,p.pool_ref,coalesce(c.address::bytea,p.pool_ref) AS emitter,p.status
 FROM market.pools p LEFT JOIN dex.contracts c ON c.deployment_id=p.deployment_id
 AND p.pool_model='singleton' AND c.role='pool_manager'
 WHERE p.chain_no=$1 AND (p.pool_model='contract' OR c.address IS NOT NULL)
), closed AS (
 DELETE FROM network.audit_work w USING pools p
 WHERE w.chain_no=$1 AND w.kind='excluded' AND w.reason IN ('disabled','unregistered')
 AND p.pool_id=ANY($3::bigint[]) AND p.emitter=w.emitter AND p.pool_ref=w.pool_ref
 RETURNING p.pool_id,p.family,w.emitter,w.pool_ref,w.from_block,coalesce(w.to_block,$2) AS last,w.reason
), depth AS (
 INSERT INTO market.pool_depth(pool_id,grid,block_number,points,state,reason)
 SELECT DISTINCT pool_id,'ticks',$2,'[]'::jsonb,'unavailable','incomplete-history' FROM closed
 WHERE family='tick' AND from_block<=last
 ON CONFLICT(pool_id) DO UPDATE SET state='unavailable',reason='incomplete-history',points='[]',
 revision=market.pool_depth.revision+1
), reopen AS (
 INSERT INTO network.audit_work AS w(chain_no,kind,reason,from_block,to_block,emitter,pool_ref,retry_at)
 SELECT $1,'backfill',CASE reason WHEN 'disabled' THEN 'enabled' ELSE 'registered' END,
 from_block,last,emitter,pool_ref,now() FROM closed WHERE from_block<=last
 ON CONFLICT(chain_no,work_id) DO UPDATE SET to_block=greatest(w.to_block,excluded.to_block)
), opening AS (
 SELECT p.emitter,p.pool_ref FROM pools p WHERE p.status='disabled' AND NOT p.pool_id=ANY($3) AND NOT EXISTS (
 SELECT FROM network.audit_work w WHERE w.chain_no=$1 AND w.to_block IS NULL
 AND w.emitter=p.emitter AND w.pool_ref=p.pool_ref)
)
INSERT INTO network.audit_work(chain_no,kind,reason,from_block,emitter,pool_ref)
SELECT $1,'excluded','disabled',$2+1,emitter,pool_ref FROM opening
ON CONFLICT DO NOTHING
