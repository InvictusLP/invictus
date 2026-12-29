WITH tokens AS (
 SELECT DISTINCT ON (raw) raw::bytea AS address,j.value AS pool,j.i,k.side
 FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY j(value,i)
 CROSS JOIN LATERAL (VALUES(j.value->>'t0',0),(j.value->>'t1',1)) k(raw,side)
 ORDER BY raw,j.i,k.side
), native AS (
 INSERT INTO asset.tokens(chain_no,vm,standard)
 SELECT $1,'evm','native' FROM tokens WHERE address IS NULL
 ON CONFLICT(chain_no) WHERE standard='native' DO NOTHING
), fresh AS (
 INSERT INTO asset.tokens(chain_no,vm,standard,address)
 SELECT $1,coalesce(pool->>'vm','evm'),coalesce(pool->>('standard'||side),'erc20'),address
 FROM tokens WHERE address IS NOT NULL ORDER BY i,side
 ON CONFLICT(chain_no,address) DO NOTHING RETURNING address
)
INSERT INTO system.outbox(topic,key,payload)
SELECT 'token.discovered',(pool->>'chain')||'/'||coalesce(pool->>('key'||side),'0x'||encode(f.address,'hex')),
 jsonb_build_object('type','token.discovered','v',1,'chain',pool->>'chain','token',coalesce(pool->>('key'||side),'0x'||encode(f.address,'hex')),
 'block',jsonb_strip_nulls(jsonb_build_object('number',pool->'height','hash',pool->>'hash')))
FROM fresh f JOIN tokens USING(address)
ORDER BY i,side
