WITH incoming AS (
 SELECT * FROM jsonb_to_recordset($2::jsonb) AS e(kind text,reason text,h bigint,i bigint,
 hash bytea,tx bytea,emitter bytea,pool bytea,topic bytea)
), work AS (
 SELECT kind,reason,h AS lo,h AS hi,hash,i,tx,emitter,pool,topic,NULL::bigint AS n
 FROM incoming WHERE kind='event'
 UNION ALL
 SELECT kind,reason,min(h),max(h),NULL,NULL,NULL,emitter,pool,NULL,
 CASE WHEN kind='emitter' THEN count(*) END FROM incoming WHERE kind<>'event'
 GROUP BY kind,reason,emitter,pool
)
INSERT INTO network.audit_work AS w(chain_no,kind,reason,from_block,to_block,block_hash,log_index,tx_hash,
 emitter,pool_ref,topic,log_count,retry_at)
SELECT $1,kind,reason,lo,hi,hash,i,tx,emitter,pool,topic,n,
 CASE WHEN kind<>'excluded' THEN to_timestamp($3::double precision/1000) END FROM work
ON CONFLICT(chain_no,work_id) DO UPDATE SET
 from_block=least(w.from_block,excluded.from_block),to_block=greatest(w.to_block,excluded.to_block),
 log_count=CASE WHEN $4 AND w.kind='emitter' AND excluded.from_block>w.to_block
 THEN w.log_count+excluded.log_count ELSE w.log_count END
WHERE w.kind IN ('emitter','excluded') AND
 (excluded.from_block<w.from_block OR excluded.to_block>w.to_block)
