-- apps/api/src/procedures/market/pools.ts at e9702c86: read the stored counts, never count pools per request.
SELECT jsonb_build_object(
    'total', d.total,
    'asOf', extract(epoch FROM d.as_of)::bigint,
    'facets', CASE WHEN octet_length(d.facets::text) <= 65536 THEN d.facets END,
    'launchpads', COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id', l.slug, 'name', l.name) ORDER BY l.slug)
        FROM (
            SELECT slug, left(name, 65) AS name
            FROM asset.launchpads
            WHERE (d.facets->'launchpads') ? slug
            ORDER BY slug
            LIMIT 65
        ) l
    ), '[]'::jsonb)
)::text
FROM market.directory_counts d
LEFT JOIN network.chains c USING (chain_no)
WHERE d.tab = $2 AND c.caip2 IS NOT DISTINCT FROM $1::text
