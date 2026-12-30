-- Evaluation time fences writes. The actual source timestamp is in routes.asOf.
INSERT INTO asset.prices AS p (token_id, price_usd, state, reason, routes, observed_at)
SELECT t.token_id, v.price::numeric, v.state, v.reason, v.routes::jsonb, to_timestamp(v.at)
FROM unnest($2::bigint[], $3::text[], $4::text[], $5::text[], $6::text[], $7::bigint[])
  AS v (id, price, state, reason, routes, at)
JOIN asset.tokens t ON t.chain_no = $1 AND (t.token_id = v.id OR t.equivalent_id = v.id)
ORDER BY t.token_id
ON CONFLICT (token_id) DO UPDATE SET price_usd = excluded.price_usd, state = excluded.state,
  reason = excluded.reason, routes = excluded.routes, observed_at = excluded.observed_at
WHERE (p.price_usd, p.state, p.reason, p.routes)
    IS DISTINCT FROM (excluded.price_usd, excluded.state, excluded.reason, excluded.routes)
