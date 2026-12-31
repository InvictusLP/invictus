INSERT INTO market.pairs(chain_no,token_a_id,token_b_id,quote_token_id,reason,confidence,registry_version)
SELECT p.chain_no,p.lo,p.hi,q.token_id,
  CASE WHEN q.tier IS DISTINCT FROM other.tier THEN 'anchor_tier'
       WHEN q.rank IS DISTINCT FROM other.rank THEN 'anchor_rank'
       ELSE 'address_order' END,
  CASE WHEN (q.tier,q.rank) IS DISTINCT FROM (other.tier,other.rank) THEN 'high' ELSE 'low' END,
  coalesce(q.registry_version,0)
FROM pairs p
CROSS JOIN LATERAL (
  SELECT t.token_id,a.tier,a.rank,a.registry_version
  FROM asset.tokens t LEFT JOIN asset.anchors a USING(token_id)
  WHERE t.chain_no=p.chain_no AND t.token_id IN (p.lo,p.hi)
  ORDER BY array_position(ARRAY['stable','native','hub','index_fund','equity'],a.tier),
           a.rank,t.address NULLS LAST
  LIMIT 1
) q
LEFT JOIN asset.anchors other ON other.token_id=CASE WHEN q.token_id=p.lo THEN p.hi ELSE p.lo END
WHERE p.lo<>p.hi
ON CONFLICT(chain_no,token_a_id,token_b_id) DO NOTHING
