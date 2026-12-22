-- Internal data-read plan only. $1: null or already validated canonical position-page
-- holding UUID; $2: requested page size. Execute only in the existing authenticated
-- owner transaction, with RLS, read-only repeatable read, and before final scope witness.
WITH owner_scope AS (
    SELECT nullif(current_setting('app.principal_id', true), '')::uuid AS principal_id
),
owned_open AS NOT MATERIALIZED (
    SELECT h.id, h.principal_id, h.wallet_id, h.position_id, h.opened_at, h.capital_usd
    FROM portfolio.holdings h
    JOIN owner_scope s ON s.principal_id = h.principal_id
    WHERE h.status = 'open'
),
anchor AS (
    SELECT h.id, h.capital_usd
    FROM owned_open h
    WHERE h.id = $1::text::uuid
),
key_window AS MATERIALIZED (
    SELECT h.*
    FROM owned_open h
    LEFT JOIN anchor a ON true
    WHERE $2::integer BETWEEN 1 AND 100
      AND ($1::text::uuid IS NULL OR (
        a.id IS NOT NULL AND CASE WHEN a.capital_usd IS NULL
            THEN h.capital_usd IS NULL AND h.id > a.id
            ELSE h.capital_usd IS NULL OR h.capital_usd < a.capital_usd
                 OR (h.capital_usd = a.capital_usd AND h.id > a.id)
        END
      ))
    ORDER BY h.capital_usd DESC NULLS LAST, h.id
    LIMIT CASE WHEN $2::integer BETWEEN 1 AND 100 THEN $2::integer + 1 ELSE 0 END
),
resolved AS MATERIALIZED (
    SELECT k.id, k.capital_usd,
      (va.holding_id IS NOT NULL AND w.id IS NOT NULL AND ch.chain_no IS NOT NULL
       AND dep.deployment_id IS NOT NULL AND v.variant_id IS NOT NULL AND pr.protocol_id IS NOT NULL
       AND c.pool_id IS NOT NULL
       AND ((c.base_token_id = p.token0_id AND c.quote_token_id = p.token1_id)
         OR (c.base_token_id = p.token1_id AND c.quote_token_id = p.token0_id))
       AND b.token_id IS NOT NULL AND q.token_id IS NOT NULL
       AND b.decimals BETWEEN 0 AND 36 AND q.decimals BETWEEN 0 AND 36
       AND isfinite(k.opened_at) AND isfinite(va.as_of)) IS TRUE AS complete,
      jsonb_build_object(
        'holdingId', k.id::text, 'positionId', k.position_id::text,
        'poolId', p.pool_id::text, 'baseTokenId', b.token_id::text, 'quoteTokenId', q.token_id::text,
        'openedAt', extract(epoch FROM k.opened_at)::text, 'capitalUsd', k.capital_usd::text,
        'caip2', ch.caip2, 'protocol', pr.slug, 'variant', v.slug, 'deployment', dep.slug,
        'poolRefHex', encode(p.pool_ref, 'hex'), 'positionRefHex', encode(pos.position_ref, 'hex'),
        'rangeLower', pos.range_lower, 'rangeUpper', pos.range_upper, 'poolTick', va.pool_tick,
        'inRange', va.in_range, 'walletVm', w.vm, 'walletAddressHex', encode(w.address, 'hex'),
        'walletLabel', w.label, 'walletKind', w.kind,
        'baseDecimals', b.decimals, 'quoteDecimals', q.decimals,
        'baseUnits', CASE WHEN c.base_token_id = p.token0_id THEN va.amount0::text ELSE va.amount1::text END,
        'quoteUnits', CASE WHEN c.base_token_id = p.token0_id THEN va.amount1::text ELSE va.amount0::text END,
        'storedValueUsd', va.value_usd::text, 'storedValueState', va.value_state,
        'valuationWrittenAt', extract(epoch FROM va.as_of)::text, 'sourceBlock', va.block_number::text
      ) AS payload
    FROM key_window k
    LEFT JOIN portfolio.valuations va ON va.holding_id = k.id AND va.principal_id = k.principal_id
    LEFT JOIN wallet.wallets w ON w.id = k.wallet_id AND w.principal_id = k.principal_id
                              AND w.removed_at IS NULL
    LEFT JOIN market.positions pos ON pos.position_id = k.position_id AND pos.status = 'open'
    LEFT JOIN market.pools p ON p.pool_id = pos.pool_id AND p.chain_no = pos.chain_no
                            AND p.variant_id = pos.variant_id
    LEFT JOIN network.chains ch ON ch.chain_no = p.chain_no AND ch.enabled
    LEFT JOIN dex.deployments dep ON dep.deployment_id = p.deployment_id
                                  AND dep.chain_no = p.chain_no AND dep.variant_id = p.variant_id
    LEFT JOIN dex.variants v ON v.variant_id = p.variant_id
    LEFT JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id
    LEFT JOIN market.pool_cards c ON c.pool_id = p.pool_id
    LEFT JOIN asset.tokens b ON b.token_id = c.base_token_id AND b.chain_no = p.chain_no
    LEFT JOIN asset.tokens q ON q.token_id = c.quote_token_id AND q.chain_no = p.chain_no
),
decision AS (
    SELECT CASE
      WHEN (SELECT principal_id FROM owner_scope) IS NULL THEN 'scope_missing'
      WHEN ($2::integer BETWEEN 1 AND 100) IS NOT TRUE THEN 'invalid_limit'
      WHEN $1::text::uuid IS NOT NULL AND NOT EXISTS (SELECT FROM anchor) THEN 'invalid_cursor'
      WHEN EXISTS (SELECT FROM resolved WHERE NOT complete) THEN 'unavailable'
      ELSE 'ready' END AS status
),
returned AS (
    SELECT *
    FROM resolved
    ORDER BY capital_usd DESC NULLS LAST, id
    LIMIT CASE WHEN $2::integer BETWEEN 1 AND 100 THEN $2::integer ELSE 0 END
)
SELECT status,
       CASE WHEN status = 'ready' THEN coalesce(
           (SELECT jsonb_agg(payload ORDER BY capital_usd DESC NULLS LAST, id) FROM returned), '[]'::jsonb
       ) ELSE '[]'::jsonb END::text AS raw_rows,
       CASE WHEN status = 'ready' AND (SELECT count(*) FROM key_window) > $2::integer
            THEN (SELECT id::text FROM returned ORDER BY capital_usd ASC NULLS FIRST, id DESC LIMIT 1)
       END AS next_id,
       CASE WHEN status = 'ready' AND (SELECT count(*) FROM key_window) > $2::integer
            THEN (SELECT translate(encode(uuid_send(id),'base64'),'+/=','-_')
                  FROM returned ORDER BY capital_usd ASC NULLS FIRST, id DESC LIMIT 1)
       END AS next_wire_cursor
FROM decision;
