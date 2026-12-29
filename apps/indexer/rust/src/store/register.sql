INSERT INTO market.pools(chain_no,variant_id,family,pool_model,deployment_id,pool_ref,pair_id,token0_id,token1_id,
 fee_kind,fee_ppb,tick_spacing,bin_step,curve,hook_id,created_block,created_on_chain_at)
SELECT $1,j.variant_id,j.family,j.pool_model,j.deployment_id,j.pool_ref,p.pair_id,a.token_id,b.token_id,
 CASE WHEN j.fee_ppb IS NULL THEN 'dynamic' ELSE 'fixed' END,j.fee_ppb,j.tick_spacing,j.bin_step,j.curve,h.hook_id,j.height,
 timestamptz 'epoch'+j.ms*interval '1 millisecond'
FROM jsonb_to_recordset($2::jsonb) j(variant_id smallint,family text,pool_model text,deployment_id integer,pool_ref bytea,
 t0 bytea,t1 bytea,fee_ppb bigint,tick_spacing integer,bin_step integer,curve text,hook bytea,height bigint,ms bigint)
JOIN asset.tokens a ON a.chain_no=$1 AND a.address IS NOT DISTINCT FROM j.t0 AND a.standard=CASE WHEN j.t0 IS NULL THEN 'native' ELSE 'erc20' END
JOIN asset.tokens b ON b.chain_no=$1 AND b.address IS NOT DISTINCT FROM j.t1 AND b.standard=CASE WHEN j.t1 IS NULL THEN 'native' ELSE 'erc20' END
JOIN market.pairs p ON p.chain_no=$1
 AND p.token_a_id=least(coalesce(a.equivalent_id,a.token_id),coalesce(b.equivalent_id,b.token_id))
 AND p.token_b_id=greatest(coalesce(a.equivalent_id,a.token_id),coalesce(b.equivalent_id,b.token_id))
LEFT JOIN dex.hooks h ON h.deployment_id=j.deployment_id AND h.address=j.hook
ON CONFLICT(deployment_id,pool_ref) DO NOTHING
