-- The block fence is independent of the price observation time. Never infer circulation.
WITH locked AS (
 SELECT j.* FROM jsonb_to_recordset($1::jsonb) j(id bigint,revision bigint,amount numeric,method text)
 JOIN asset.prices p ON p.token_id=j.id
 ORDER BY p.token_id FOR NO KEY UPDATE OF p
), sampled AS (
 UPDATE asset.supply_due q SET block_number=$2,observed_at=now(),after_pool=0,revision=q.revision+1,
   valid_until=now()+$4::int*interval '1 second',next_at=now()+$3::int*interval '1 second'
 FROM locked j
 WHERE q.token_id=j.id AND q.revision=j.revision AND (q.block_number IS NULL OR q.block_number<=$2)
 RETURNING q.token_id,q.observed_at,q.valid_until,q.block_number,j.amount,j.method
), snapshots AS (
 INSERT INTO asset.supply_snapshots(token_id,observed_at,valid_until,block_number,total_supply,method)
 SELECT token_id,observed_at,valid_until,block_number,amount,method FROM sampled
)
UPDATE asset.prices p SET total_supply=s.amount,supply_source=s.method,
  review_id=NULL,circulating_supply=NULL
FROM sampled s WHERE s.token_id=p.token_id AND (p.total_supply,p.supply_source) IS DISTINCT FROM (s.amount,s.method)
