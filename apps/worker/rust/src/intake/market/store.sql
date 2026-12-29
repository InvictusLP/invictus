-- One price for a token and everything 1:1 with it. Supply columns belong to another job and are left alone. An
-- unchanged price is written again only to move its time on, at most twice a minute.
INSERT INTO asset.prices AS p (token_id, price_usd, state, reason, routes, observed_at)
SELECT t.token_id, v.price::numeric, v.state, v.reason, v.routes::jsonb, to_timestamp(v.at)
FROM unnest($2::bigint[], $3::text[], $4::text[], $5::text[], $6::text[], $7::bigint[])
  AS v (id, price, state, reason, routes, at)
JOIN asset.tokens t ON t.chain_no = $1 AND (t.token_id = v.id OR t.equivalent_id = v.id)
ON CONFLICT (token_id) DO UPDATE SET price_usd = excluded.price_usd, state = excluded.state,
  reason = excluded.reason, routes = excluded.routes, observed_at = excluded.observed_at
WHERE (p.price_usd, p.state, p.reason, p.routes)
    IS DISTINCT FROM (excluded.price_usd, excluded.state, excluded.reason, excluded.routes)
  OR excluded.observed_at >= p.observed_at + interval '30 seconds'
