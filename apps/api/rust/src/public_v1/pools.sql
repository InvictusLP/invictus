-- TVL-only ordered cohort of apps/api/src/reads/discover.ts at e9702c86.
-- All selectors are bound; only the certified TVL scope is admitted by Rust.
SELECT row_to_json(selected)::text FROM (
 SELECT c.pool_id, ch.caip2, pr.slug AS protocol, v.slug AS variant, d.slug AS deployment,
    p.pool_model, encode(p.pool_ref, 'hex') AS pool_ref,
    (c.fee_ppb * 0.0000001::numeric)::text AS fee,
    c.spacing, v.family, encode(h.address, 'hex') AS hook,
    l.slug AS launchpad_slug, l.name AS launchpad_name, c.tags,
    extract(epoch FROM c.pool_created_at)::bigint AS pool_at,
    extract(epoch FROM c.token_created_at)::bigint AS token_at,
    c.price_usd::text AS price, c.market_cap_usd::text AS cap, c.fdv_usd::text AS fdv,
    c.circulating_pct::text AS circulating, c.tvl_usd::text AS tvl,
    c.gaps, c.sources, extract(epoch FROM c.as_of)::bigint AS as_of,
    ((c.sources ? 'projector') OR coalesce(w.sources ? 'projector', false)) AS managed,
    jsonb_build_object('address', encode(bt.address, 'hex'), 'symbol', bt.symbol, 'name', bt.name,
                      'logo', bt.logo_url, 'decimals', bt.decimals) AS base,
    jsonb_build_object('address', encode(qt.address, 'hex'), 'symbol', qt.symbol, 'name', qt.name,
                      'logo', qt.logo_url, 'decimals', qt.decimals) AS quote,
    w.price_change_pct::text AS price_change, w.volume_usd::text AS volume,
    w.fees_usd::text AS fees, w.fee_apr::text AS apr, w.trend::text[] AS trend,
    (div((w.tvl_usd-w.tvl_prev_usd)*1000000, nullif(w.tvl_prev_usd,0))*0.0001)::text AS tvl_change,
    (div((w.volume_usd-w.volume_prev_usd)*1000000, nullif(w.volume_prev_usd,0))*0.0001)::text AS volume_change,
    (div((w.fees_usd-w.fees_prev_usd)*1000000, nullif(w.fees_prev_usd,0))*0.0001)::text AS fees_change,
    (div((w.fee_apr-w.fee_apr_prev)*1000000, nullif(w.fee_apr_prev,0))*0.0001)::text AS apr_change,
    extract(epoch FROM w.as_of)::bigint AS window_at
 FROM market.pool_cards c
 JOIN market.pools p ON p.pool_id = c.pool_id
 JOIN network.chains ch ON ch.chain_no = c.chain_no AND ch.enabled
 JOIN dex.deployments d ON d.deployment_id = p.deployment_id
 JOIN dex.variants v ON v.variant_id = c.variant_id
 JOIN dex.protocols pr ON pr.protocol_id = c.protocol_id
 JOIN asset.tokens bt ON bt.token_id = c.base_token_id
 JOIN asset.tokens qt ON qt.token_id = c.quote_token_id
 LEFT JOIN dex.hooks h ON h.hook_id = p.hook_id
 LEFT JOIN asset.launchpads l ON l.launchpad_id = c.launchpad_id
 LEFT JOIN market.pool_windows w ON w.pool_id = c.pool_id AND w.timeframe = $1
 WHERE ($2::text IS NULL OR ch.caip2 = $2)
  AND (NOT $7::boolean OR c.has_hook)
  AND ($8::text IS NULL OR pr.slug = $8)
  AND ($5::bigint IS NULL
    OR ($4::text IS NULL AND c.tvl_usd IS NULL AND c.pool_id > $5)
    OR ($4 IS NOT NULL AND (c.tvl_usd IS NULL
      OR ($3::boolean AND c.tvl_usd > $4::numeric)
      OR (NOT $3 AND c.tvl_usd < $4::numeric)
      OR (c.tvl_usd = $4::numeric AND c.pool_id > $5))))
 ORDER BY CASE WHEN $3 THEN c.tvl_usd END ASC NULLS LAST,
          CASE WHEN NOT $3 THEN c.tvl_usd END DESC NULLS LAST,
          c.pool_id
 LIMIT $6
) AS selected

ORDER BY CASE WHEN $3 THEN selected.tvl::numeric END ASC NULLS LAST,
         CASE WHEN NOT $3 THEN selected.tvl::numeric END DESC NULLS LAST,
         selected.pool_id
