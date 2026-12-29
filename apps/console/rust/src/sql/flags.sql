SELECT d.deployment_id AS "deploymentId", d.slug, d.chain_no AS "chainNo",
       json_agg(json_build_object('action', a.action, 'enabled', coalesce(f.enabled,false),
               'cycleRef', f.cycle_ref, 'setAt', to_char(f.set_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY a.position) AS actions
FROM dex.deployments d
CROSS JOIN unnest(ARRAY['deposit','add','remove','claim-fees','rebalance','swap','limit-order'])
   WITH ORDINALITY AS a(action,position)
LEFT JOIN execution.action_flags f ON f.deployment_id=d.deployment_id AND f.action=a.action
GROUP BY d.deployment_id ORDER BY d.chain_no, d.slug
