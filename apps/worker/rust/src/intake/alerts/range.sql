WITH RECURSIVE clock AS (SELECT timestamptz 'epoch'+$3::bigint*interval '1 ms' AS at),
page AS MATERIALIZED (
 SELECT r.id,r.principal_id,r.kind,r.subject,r.delivery,r.last_fired_at,r.muted_until,
   r.condition->>'thresholdPercent' AS threshold,
   regexp_match(r.subject,'^(position|pool):([a-z0-9-]+):([^:]+):([^:]+):([^:]+):0x([0-9a-f]{1,64})(:([0-9]{1,78}))?$') AS parts
 FROM alert.rules r WHERE r.enabled AND r.deleted_at IS NULL AND r.id>$1::text::uuid
   AND r.kind IN ('out-of-range','back-in-range','near-edge','source-stale')
   AND (r.subject LIKE 'position:%' OR r.subject LIKE 'pool:%')
 ORDER BY r.id LIMIT $2::integer
), refs(id,n,bytes) AS (
 SELECT id,parts[8]::numeric,''::bytea FROM page WHERE parts[1]='position' AND parts[8] IS NOT NULL
 UNION ALL
 SELECT id,div(n,256),decode(lpad(to_hex(mod(n,256)::int),2,'0'),'hex')||bytes
 FROM refs WHERE n>0 OR length(bytes)=0
), targets AS (
 SELECT r.*,pl.pool_id,pl.chain_no,pr.protocol_id,pl.deployment_id,pl.token0_id,pl.token1_id,trim(ch.name) AS chain_name
 FROM page r JOIN network.chains ch ON ch.slug=r.parts[2] AND ch.vm='evm'
 JOIN dex.protocols pr ON pr.slug=r.parts[3]
 JOIN dex.variants v ON v.protocol_id=pr.protocol_id AND v.slug=r.parts[4]
 JOIN dex.deployments d ON d.chain_no=ch.chain_no AND d.variant_id=v.variant_id AND d.slug=r.parts[5]
 JOIN market.pools pl ON pl.deployment_id=d.deployment_id AND pl.pool_ref=decode(lpad(r.parts[6],40,'0'),'hex')
), looked AS (
 SELECT x.id,x.principal_id,CASE x.kind
     WHEN 'out-of-range' THEN NOT va.in_range
     WHEN 'back-in-range' THEN va.in_range
     ELSE va.in_range AND x.threshold IS NOT NULL
       AND least(va.pool_tick-p.range_lower,p.range_upper-va.pool_tick)::numeric*100
         <=x.threshold::numeric*(p.range_upper-p.range_lower) END AS holds,
   CASE WHEN trim(a.symbol) COLLATE "C" ~ '^[A-Za-z0-9._$+-]{1,40}$'
          AND trim(b.symbol) COLLATE "C" ~ '^[A-Za-z0-9._$+-]{1,40}$'
          AND x.chain_name COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9 .-]{0,63}$'
     THEN trim(a.symbol)||'/'||trim(b.symbol)||' on '||x.chain_name END AS label,
   CASE x.kind WHEN 'out-of-range' THEN ' left its range'
               WHEN 'back-in-range' THEN ' is back in its range'
               ELSE ' is near the edge of its range' END AS change
 FROM targets x JOIN refs f ON f.id=x.id AND f.n=0 AND length(f.bytes)>0
 JOIN market.positions p ON p.pool_id=x.pool_id AND p.position_ref=f.bytes
 JOIN portfolio.holdings h ON h.position_id=p.position_id AND h.principal_id=x.principal_id AND h.status='open'
 JOIN portfolio.valuations va ON va.holding_id=h.id
 JOIN wallet.wallets own ON own.id=h.wallet_id
 JOIN wallet.wallets w ON w.principal_id=own.principal_id AND w.vm=own.vm AND w.address=own.address
   AND w.removed_at IS NULL
 JOIN network.chains ch ON ch.chain_no=x.chain_no
 LEFT JOIN dex.contracts m ON m.deployment_id=x.deployment_id AND m.role='position_manager'
 LEFT JOIN asset.tokens a ON a.token_id=x.token0_id LEFT JOIN asset.tokens b ON b.token_id=x.token1_id
 LEFT JOIN market.pool_cards c ON c.pool_id=x.pool_id
 WHERE x.kind<>'source-stale' AND (p.custody<>'wallet' OR p.position_model<>'nft' OR (
   p.status='open' AND ch.enabled AND w.vm='evm' AND w.address=p.owner AND p.liquidity IS NOT NULL
   AND (p.liquidity <> 0 OR (va.amount0 = 0 AND va.amount1 = 0))
   AND va.in_range=(p.range_lower<=va.pool_tick AND va.pool_tick<p.range_upper)
   AND a.symbol<>'' AND a.name<>'' AND a.decimals IS NOT NULL AND b.symbol<>'' AND b.name<>'' AND b.decimals IS NOT NULL
   AND c.chain_no=p.chain_no AND c.variant_id=p.variant_id AND c.protocol_id=x.protocol_id
   AND (c.base_token_id,c.quote_token_id) IN ((x.token0_id,x.token1_id),(x.token1_id,x.token0_id))))
   AND NOT EXISTS (
     SELECT 1 FROM market.positions other JOIN market.pools op ON op.pool_id=other.pool_id
     LEFT JOIN dex.contracts om ON om.deployment_id=op.deployment_id AND om.role='position_manager'
     WHERE p.custody='wallet' AND p.position_model='nft'
       AND other.chain_no = p.chain_no AND other.position_model = 'nft' AND other.position_id <> p.position_id
       AND ltrim(other.position_ref, decode('00','hex')) = ltrim(p.position_ref, decode('00','hex'))
       AND (op.deployment_id = x.deployment_id OR om.address = m.address) IS NOT FALSE
       AND (
         (other.status = 'open' AND (op.deployment_id = x.deployment_id OR om.address = m.address))
         OR (other.status = 'open' AND other.liquidity IS DISTINCT FROM 0 AND EXISTS (
           SELECT 1 FROM wallet.wallets ow WHERE ow.principal_id = x.principal_id AND ow.vm = 'evm'
             AND ow.address = other.owner AND ow.removed_at IS NULL))
         OR EXISTS (
           SELECT 1 FROM portfolio.holdings oh JOIN wallet.wallets ow ON ow.id = oh.wallet_id
           JOIN wallet.wallets active ON active.principal_id = ow.principal_id AND active.vm = ow.vm
             AND active.address = ow.address AND active.removed_at IS NULL
           WHERE oh.position_id = other.position_id AND oh.principal_id = x.principal_id AND oh.status = 'open'))
   )
 UNION ALL
 SELECT x.id,x.principal_id,h.updated_at<clock.at-$4::integer*interval '1 second',NULL,NULL
 FROM targets x JOIN network.heads h ON h.chain_no=x.chain_no CROSS JOIN clock
 WHERE x.kind='source-stale' AND x.parts[1]='pool' AND x.parts[8] IS NULL
), moved AS (
 INSERT INTO alert.range_state(rule_id,principal_id,holds,as_of)
 SELECT id,principal_id,holds,clock.at FROM looked CROSS JOIN clock
 ON CONFLICT(rule_id) DO UPDATE SET holds=excluded.holds,as_of=excluded.as_of
 WHERE alert.range_state.holds IS DISTINCT FROM excluded.holds
 RETURNING rule_id,holds,xmax=0 AS baseline
), notes AS (
 SELECT r.id,r.principal_id,r.kind,r.subject,r.delivery,
   CASE WHEN r.kind='source-stale' THEN 'The data of a pool you watch is stale'
        WHEN length(l.label||l.change)<=120 THEN l.label||l.change ELSE 'A position'||l.change END AS title,
   CASE WHEN r.kind='source-stale' THEN '/discover' ELSE '/positions' END AS href,'{}'::jsonb AS payload
 FROM moved m JOIN page r ON r.id=m.rule_id JOIN looked l ON l.id=m.rule_id CROSS JOIN clock
 WHERE m.holds AND NOT m.baseline AND (r.muted_until IS NULL OR r.muted_until<=clock.at)
   AND (r.last_fired_at IS NULL OR extract(epoch FROM clock.at)>=extract(epoch FROM r.last_fired_at)::bigint
     +coalesce((r.delivery->>'cooldownSeconds')::bigint,0))
)
