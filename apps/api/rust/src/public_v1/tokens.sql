-- Pinned incumbent registry read: apps/api/src/procedures/market/tokens.ts (e9702c86).
SELECT row_to_json(registry)::text
FROM (
    SELECT t.token_id, encode(t.address, 'hex') AS address, t.symbol, t.name,
           t.logo_url AS logo, t.decimals, t.standard, g.class AS group_class,
           p.price_usd::text AS price, p.state, p.reason,
           floor(extract(epoch FROM p.observed_at))::bigint AS observed, p.observed_at > statement_timestamp() AS future
    FROM asset.tokens t
    JOIN network.chains ch ON ch.chain_no = t.chain_no AND ch.enabled
    LEFT JOIN asset.groups g ON g.group_id = t.group_id
    LEFT JOIN asset.prices p ON p.token_id = t.token_id
    WHERE ch.caip2 = $1 AND (t.standard = 'native' OR t.trust_tier = 'trusted')
      AND t.symbol IS NOT NULL AND t.name IS NOT NULL AND t.decimals IS NOT NULL
      AND ($2::text IS NULL OR t.symbol ILIKE $2 OR t.name ILIKE $2
           OR encode(t.address, 'hex') LIKE $3 OR t.address = $5::bytea)
    ORDER BY (t.standard = 'native') DESC, coalesce(g.class = 'stable', false) DESC, t.symbol, t.token_id
    LIMIT $4
) AS registry
ORDER BY (registry.standard = 'native') DESC, coalesce(registry.group_class = 'stable', false) DESC, registry.symbol, registry.token_id
