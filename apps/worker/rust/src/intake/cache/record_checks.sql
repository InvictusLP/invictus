WITH reports AS MATERIALIZED (
  SELECT * FROM jsonb_to_recordset($1::text::jsonb)
    AS r(deployment integer,block bigint,checked integer,differences jsonb)
), recorded AS (
  INSERT INTO system.checks(deployment_id,name,at_block,checked,mismatches)
  SELECT deployment,'pool_state',block,checked,jsonb_array_length(differences)
  FROM reports RETURNING id,deployment_id
)
INSERT INTO system.check_mismatches(check_id,subject,field,stored,onchain)
SELECT c.id,m.subject,m.field,m.stored,m.onchain
FROM recorded c JOIN reports r ON c.deployment_id=r.deployment
CROSS JOIN LATERAL jsonb_to_recordset(r.differences)
  AS m(subject text,field text,stored text,onchain text)
