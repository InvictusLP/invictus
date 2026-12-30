INSERT INTO network.quarantine AS q(chain_no,key,reason,raw)
SELECT $1,'emitter:'||j.emitter,'emitter-unanswered',
 jsonb_build_object('emitter',j.emitter,'logs',sum(j.logs),'firstBlock',min(j.height),'lastBlock',max(j.height))
FROM jsonb_to_recordset($2::jsonb) j(emitter text,height bigint,logs bigint)
LEFT JOIN network.quarantine seen ON seen.chain_no=$1 AND seen.key='emitter:'||j.emitter
WHERE seen.key IS NULL OR j.height>(seen.raw->>'lastBlock')::bigint
GROUP BY j.emitter ORDER BY j.emitter
ON CONFLICT(chain_no,key) DO UPDATE SET raw=q.raw||jsonb_build_object(
 'logs',(q.raw->>'logs')::bigint+(excluded.raw->>'logs')::bigint,'lastBlock',excluded.raw->'lastBlock')
