-- Inspect the necessary column privileges without touching any queued data.
WITH required(schema_name, relation_name, column_name, privilege) AS (
    VALUES
        ('system','outbox','id','SELECT'),
        ('system','outbox','topic','SELECT'),
        ('system','outbox','payload','SELECT'),
        ('system','outbox','dispatched_at','SELECT'),
        ('system','outbox','dispatched_at','UPDATE'),
        ('worker_job','control','lock_marker','UPDATE'),
        ('worker_job','jobs','kind','SELECT'),
        ('worker_job','jobs','key','SELECT'),
        ('worker_job','jobs','outbox_id','SELECT'),
        ('worker_job','jobs','payload','SELECT'),
        ('worker_job','jobs','state','SELECT'),
        ('worker_job','jobs','terminal_code','SELECT'),
        ('worker_job','jobs','kind','INSERT'),
        ('worker_job','jobs','key','INSERT'),
        ('worker_job','jobs','outbox_id','INSERT'),
        ('worker_job','jobs','payload','INSERT'),
        ('worker_job','jobs','state','INSERT'),
        ('worker_job','jobs','terminal_code','INSERT'),
        ('worker_job','jobs','finished_at','INSERT'),
        ('worker_job','rejected','outbox_id','INSERT'),
        ('worker_job','rejected','code','INSERT'),
        ('worker_job','rejected','outbox_id','SELECT'),
        ('worker_job','rejected','code','SELECT')
), required_arbiters(relation_name, columns) AS (
    VALUES
        ('jobs', ARRAY['key','kind']::text[]),
        ('rejected', ARRAY['outbox_id']::text[])
)
SELECT NOT pg_is_in_recovery()
   AND current_setting('default_transaction_read_only') = 'off'
   AND (
       SELECT count(*) = 2
       FROM required_arbiters AS expected
       WHERE EXISTS (
           SELECT 1
           FROM pg_namespace AS ns
           JOIN pg_class AS rel ON rel.relnamespace = ns.oid
           JOIN pg_constraint AS arbiter ON arbiter.conrelid = rel.oid
           JOIN pg_index AS idx ON idx.indexrelid = arbiter.conindid
           WHERE ns.nspname = 'worker_job' AND rel.relname = expected.relation_name
             AND arbiter.contype = 'p' AND arbiter.convalidated AND NOT arbiter.condeferrable
             AND idx.indrelid = rel.oid AND idx.indisunique AND idx.indisvalid
             AND idx.indisready AND idx.indimmediate
             AND ARRAY(
                 SELECT att.attname::text
                 FROM unnest(arbiter.conkey) AS key(attnum)
                 JOIN pg_attribute AS att
                   ON att.attrelid = rel.oid AND att.attnum = key.attnum AND NOT att.attisdropped
                 ORDER BY att.attname::text COLLATE "C"
             ) = expected.columns
       )
   )
   AND bool_and(coalesce(
           has_schema_privilege(ns.oid,'USAGE')
           AND rel.relkind = 'r'
           AND NOT rel.relrowsecurity
           AND has_column_privilege(rel.oid, att.attnum, requirement.privilege),
           false))
FROM required AS requirement
LEFT JOIN pg_namespace AS ns ON ns.nspname = requirement.schema_name
LEFT JOIN pg_class AS rel ON rel.relnamespace = ns.oid AND rel.relname = requirement.relation_name
LEFT JOIN pg_attribute AS att ON att.attrelid = rel.oid AND att.attname = requirement.column_name
   AND att.attnum > 0 AND NOT att.attisdropped
