-- The block fence is independent of the price observation time. Never infer circulation.
-- The reader asks for finalized data. An EVM sample must also be at or below the indexed head; a Solana head is only
-- as new as the last indexed trade, so it cannot bound a finalized slot.
-- A sample older than the interval is taken again before it expires, but not at once.
WITH locked AS (
 SELECT j.* FROM jsonb_to_recordset($1::jsonb) j(id bigint,revision bigint,amount numeric,method text)
 JOIN asset.prices p ON p.token_id=j.id
 ORDER BY p.token_id FOR NO KEY UPDATE OF p
), sample AS (
 SELECT to_timestamp($5::bigint) AS at
), sampled AS (
 UPDATE asset.supply_due q SET block_number=$2,observed_at=s.at,after_pool=0,revision=q.revision+1,
   valid_until=s.at+$4::int*interval '1 second',
   next_at=greatest(s.at+$3::int*interval '1 second',
     now()+least($3::int*interval '1 second',(s.at+$4::int*interval '1 second'-now())/3))
 FROM locked j, sample s
 WHERE q.token_id=j.id AND q.revision=j.revision AND (q.block_number IS NULL OR q.block_number<$2)
   AND (q.observed_at IS NULL OR q.observed_at<s.at)
   AND s.at<=now() AND s.at>now()-$4::int*interval '1 second'
   AND EXISTS (SELECT FROM network.chains c LEFT JOIN network.heads h USING(chain_no) WHERE c.chain_no=q.chain_no
     AND (c.vm<>'evm' OR (h.latest_time>=s.at AND $2<=h.latest_block)))
 RETURNING q.token_id,q.observed_at,q.valid_until,q.block_number,j.amount,j.method
), snapshots AS (
 INSERT INTO asset.supply_snapshots(token_id,observed_at,valid_until,block_number,total_supply,method)
 SELECT token_id,observed_at,valid_until,block_number,amount,method FROM sampled
)
UPDATE asset.prices p SET total_supply=s.amount,supply_source=s.method,
  review_id=NULL,circulating_supply=NULL
FROM sampled s WHERE s.token_id=p.token_id AND
  ((p.total_supply,p.supply_source) IS DISTINCT FROM (s.amount,s.method) OR p.review_id IS NOT NULL)
