SELECT id, chain_no AS "chainNo", slug AS deployment, name, at_block::text AS "atBlock",
       checked, mismatches, to_char(checked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "checkedAt"
FROM (
  SELECT DISTINCT ON (k.deployment_id,k.name) k.id, d.chain_no, d.slug, k.name, k.at_block,
    k.checked, k.mismatches, k.checked_at
  FROM system.checks k JOIN dex.deployments d USING (deployment_id)
  ORDER BY k.deployment_id,k.name,k.id DESC
) latest ORDER BY (mismatches>0) DESC, checked_at DESC, id DESC
