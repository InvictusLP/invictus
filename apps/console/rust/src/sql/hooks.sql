SELECT h.hook_id AS id, d.slug AS deployment, d.chain_no AS "chainNo",
       '0x'||encode(h.address,'hex') AS address, h.permissions, h.returns_delta AS "returnsDelta",
       h.review, h.findings->>'note' AS note, to_char(h.reviewed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "reviewedAt"
FROM dex.hooks h JOIN dex.deployments d USING (deployment_id)
WHERE $1::text IS NULL OR h.review=$1
ORDER BY (h.review='unchecked') DESC, h.hook_id LIMIT 200
