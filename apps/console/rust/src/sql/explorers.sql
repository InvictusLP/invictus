SELECT c.slug AS chain, e.chain_no AS "chainNo", e.name, e.rank, e.tx_url AS "txUrl",
       e.address_url AS "addressUrl", to_char(e.checked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "checkedAt"
FROM network.explorers e JOIN network.chains c USING (chain_no)
ORDER BY c.slug, e.rank, e.name
