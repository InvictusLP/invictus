WITH pairs AS (
 SELECT j.*,least(coalesce(a.equivalent_id,a.token_id),coalesce(b.equivalent_id,b.token_id)) AS lo,
 greatest(coalesce(a.equivalent_id,a.token_id),coalesce(b.equivalent_id,b.token_id)) AS hi
 FROM jsonb_to_recordset($2::jsonb) j(t0 bytea,t1 bytea,deployment_id integer,hook bytea,permissions integer)
 JOIN asset.tokens a ON a.chain_no=$1 AND a.address IS NOT DISTINCT FROM j.t0 AND a.standard=CASE WHEN j.t0 IS NULL THEN 'native' ELSE 'erc20' END
 JOIN asset.tokens b ON b.chain_no=$1 AND b.address IS NOT DISTINCT FROM j.t1 AND b.standard=CASE WHEN j.t1 IS NULL THEN 'native' ELSE 'erc20' END
), hooks AS (
 INSERT INTO dex.hooks(deployment_id,address,permissions,returns_delta)
 SELECT deployment_id,hook,permissions,(permissions&15)<>0 FROM pairs WHERE hook IS NOT NULL AND lo<>hi
 ON CONFLICT(deployment_id,address) DO NOTHING
)
INSERT INTO market.pairs(chain_no,token_a_id,token_b_id,quote_token_id,reason,confidence,registry_version)
SELECT $1,lo,hi,hi,'address_order','low',0 FROM pairs WHERE lo<>hi
ON CONFLICT(chain_no,token_a_id,token_b_id) DO NOTHING
