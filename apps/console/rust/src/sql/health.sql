WITH clock AS (SELECT date_trunc('milliseconds', now()) AS at),
heads AS (
 SELECT c.chain_no,c.slug,h.latest_block,greatest(0, round(extract(epoch FROM (at - date_trunc('milliseconds', h.updated_at))))) AS seconds
 FROM network.chains c CROSS JOIN clock LEFT JOIN network.heads h USING(chain_no)
), cursors AS (
 SELECT chain_no,dataset,cursor_block,greatest(0, round(extract(epoch FROM (at - date_trunc('milliseconds', updated_at))))) AS seconds
 FROM network.checkpoints,clock WHERE scope='' AND cursor_block IS NOT NULL AND updated_at IS NOT NULL
), usage AS (
 SELECT chain_no,provider,sum(requests) AS requests,sum(errors) AS errors
 FROM network.rpc_usage,clock WHERE bucket >= at - $2::int * interval '1 hour' AND chain_no IS NOT NULL
 GROUP BY chain_no,provider
), rpc AS (
 SELECT r.chain_no,coalesce(c.slug,r.chain_no::text) AS chain,r.provider,r.latency_ms,
        greatest(0, round(extract(epoch FROM (at - date_trunc('milliseconds', r.checked_at))))) AS seconds,coalesce(u.requests,0) AS requests,coalesce(u.errors,0) AS errors
 FROM network.rpc_health r CROSS JOIN clock
 LEFT JOIN usage u USING(chain_no,provider) LEFT JOIN network.chains c USING(chain_no)
), missing AS (SELECT json_build_object('state','unavailable','reason','the chain has no head yet') AS no_head)
SELECT json_build_object('asOf',to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'windowHours',$2::int,
 'chains',coalesce((SELECT json_agg(json_build_object(
   'chain',h.slug,
   'head',CASE WHEN latest_block IS NULL THEN no_head ELSE json_build_object(
     'state',CASE WHEN h.seconds>$1::int THEN 'stale' ELSE 'exact' END,
     'ageSeconds',h.seconds,'value',latest_block::text) END,
   'datasets',coalesce((SELECT json_agg(json_build_object(
     'dataset',k.dataset,'cursorBlock',k.cursor_block::text,'lagBlocks',
     CASE WHEN latest_block IS NULL THEN no_head ELSE json_build_object(
       'state',CASE WHEN k.seconds>$1::int THEN 'stale' ELSE 'exact' END,
       'ageSeconds',k.seconds,'value',greatest(0,latest_block-k.cursor_block)::text) END
   ) ORDER BY k.dataset) FROM cursors k WHERE k.chain_no=h.chain_no),'[]')
 ) ORDER BY h.chain_no) FROM heads h),'[]'),
 'providers',coalesce((SELECT json_agg(json_build_object(
   'chain',chain,'provider',provider,'requests',requests::text,'errors',errors::text,
   'latencyMs',CASE WHEN latency_ms IS NULL THEN json_build_object('state','unavailable','reason','the last check failed')
     ELSE json_build_object('state',CASE WHEN seconds>$1::int THEN 'stale' ELSE 'exact' END,
       'ageSeconds',seconds,'value',latency_ms) END,
   'errorRate',CASE WHEN requests=0 THEN json_build_object('state','unavailable','reason','no calls in the window')
     ELSE json_build_object('state','exact','ageSeconds',0,'value',
       div(errors::numeric,requests)::text||'.'||lpad(mod(div(errors::numeric*10000,requests),10000)::text,4,'0')) END
 ) ORDER BY chain_no,provider) FROM rpc),'[]'),
 'queues',json_build_object('state','unavailable','reason','queue depth is held in the queue Redis, which the console does not read yet'),
 'providerBudgets',json_build_object('state','unavailable','reason','provider budgets are held in the cache Redis, which the console does not read yet')
)::text FROM clock,missing
