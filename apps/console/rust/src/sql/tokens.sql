SELECT t.token_id AS "tokenId", t.chain_no AS "chainNo", '0x'||encode(t.address,'hex') AS address,
       t.symbol, t.name, to_char(e.added_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "addedAt"
FROM asset.list_entries e JOIN asset.tokens t USING (token_id)
WHERE e.list='verified' AND e.removed_at IS NULL ORDER BY e.added_at DESC,t.token_id LIMIT 500
