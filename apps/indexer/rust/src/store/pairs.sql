WITH pairs AS (
 SELECT j.*,least(coalesce(a.equivalent_id,a.token_id),coalesce(b.equivalent_id,b.token_id)) AS lo,
 greatest(coalesce(a.equivalent_id,a.token_id),coalesce(b.equivalent_id,b.token_id)) AS hi
 FROM jsonb_to_recordset($2::jsonb) j(t0 bytea,t1 bytea,deployment_id integer,hook bytea,permissions integer)
 JOIN asset.tokens a ON a.chain_no=$1 AND a.address IS NOT DISTINCT FROM j.t0
 JOIN asset.tokens b ON b.chain_no=$1 AND b.address IS NOT DISTINCT FROM j.t1
), hooks AS (
 INSERT INTO dex.hooks(deployment_id,address,permissions,returns_delta)
 SELECT deployment_id,hook,permissions,(permissions&15)<>0 FROM pairs WHERE hook IS NOT NULL AND lo<>hi
 ON CONFLICT(deployment_id,address) DO NOTHING
)
INSERT INTO market.pairs(chain_no,token_a_id,token_b_id,quote_token_id,reason,confidence,registry_version)
SELECT $1,lo,hi,coalesce(anchor.token_id,hi),
 CASE WHEN anchor.token_id IS NULL THEN 'address_order' ELSE 'anchor_rank' END,
 CASE WHEN anchor.token_id IS NULL THEN 'low' ELSE 'high' END,coalesce(anchor.registry_version,0)
FROM pairs LEFT JOIN LATERAL (
 SELECT a.* FROM asset.anchors a WHERE a.token_id IN (lo,hi)
 ORDER BY array_position(ARRAY['stable','native','hub','index_fund','equity'],a.tier),a.rank,a.token_id LIMIT 1
) anchor ON true WHERE lo<>hi
ON CONFLICT(chain_no,token_a_id,token_b_id) DO NOTHING
