SELECT coalesce(jsonb_agg(j.value || jsonb_build_object(
  'deployment_id', d.deployment_id, 'variant_id', d.variant_id, 'family', v.family,
  'pool_model',v.pool_model,'chain',n.caip2) ORDER BY j.i),'[]'::jsonb)::text
FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY j(value,i)
JOIN dex.contracts c ON c.address=(j.value->>'emitter')::bytea AND c.role IN ('factory','pool_manager')
JOIN dex.deployments d USING(deployment_id)
JOIN network.chains n ON n.chain_no=d.chain_no
JOIN dex.variants v ON v.variant_id=d.variant_id
JOIN dex.protocols p USING(protocol_id)
WHERE d.chain_no=$1 AND d.vm='evm' AND p.slug||'/'||v.slug=j.value->>'pair'
 AND v.family IN ('tick','reserve','bin','oracle')
 AND (v.family='tick')=((j.value->>'tick_spacing') IS NOT NULL)
 AND (v.family='bin')=((j.value->>'bin_step') IS NOT NULL)
 AND (v.pool_model='contract')=(c.role='factory')
