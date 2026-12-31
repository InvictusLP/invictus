WITH inserted AS (
 INSERT INTO market.swaps
 SELECT incoming.* FROM jsonb_populate_recordset(NULL::market.swaps, (
   SELECT jsonb_agg(j||jsonb_build_object('block_time',
     timestamptz 'epoch'+(j->>'ms')::bigint*interval '1 millisecond') ORDER BY i)
   FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY input(j,i))) incoming
 WHERE NOT EXISTS (
 SELECT 1 FROM market.swaps stored WHERE stored.chain_no=incoming.chain_no AND stored.block_time=incoming.block_time
 AND stored.block_hash=incoming.block_hash AND stored.tx_hash=incoming.tx_hash
 AND stored.event_ordinal=0 AND stored.event_index=incoming.event_index)
 ON CONFLICT DO NOTHING RETURNING pool_id,block_number,block_time
), changed AS (
 UPDATE market.pool_due q SET window_at=now(),
   rebuild_from_at=CASE WHEN q.rebuild_from_at IS NULL AND EXISTS (
     SELECT FROM (SELECT block_time FROM market.swaps WHERE pool_id=v.pool_id ORDER BY block_time DESC LIMIT 1) prior
     WHERE NOT EXISTS (SELECT FROM market.swap_minutes m WHERE m.pool_id=v.pool_id
       AND m.starts_at=date_trunc('minute',prior.block_time) AND m.last_at=prior.block_time
       AND (m.starts_at=ANY(v.minutes) OR m.swaps=(SELECT count(*) FROM market.swaps s WHERE s.pool_id=v.pool_id
         AND s.block_time>=m.starts_at AND s.block_time<m.starts_at+interval '1 minute')))
   ) THEN '-infinity' ELSE q.rebuild_from_at END,
   trade_block=CASE WHEN p.family='tick' AND p.pool_model='contract'
   THEN greatest(q.trade_block,v.height) END
 FROM (SELECT pool_id,max(block_number) AS height,
   array_agg(DISTINCT date_trunc('minute',block_time)) AS minutes FROM inserted GROUP BY pool_id) v JOIN market.pools p USING(pool_id)
 WHERE q.pool_id=v.pool_id
), emitted AS (
 INSERT INTO system.outbox(topic,key,payload)
 SELECT 'swap',pool_id::text||'/'||block_number::text,
 jsonb_build_object('poolId',pool_id::text,'blockNumber',block_number::text) FROM inserted
)
SELECT DISTINCT pool_id, floor(extract(epoch FROM block_time))::bigint AS seconds FROM inserted
