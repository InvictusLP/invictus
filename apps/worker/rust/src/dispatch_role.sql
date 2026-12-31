-- The local dispatch executable owns only the outbox marker and receipt inserts,
-- not jobs already recorded, other business data, privileged routines or roles.
WITH login AS (
    SELECT r.oid
    FROM pg_roles r
    JOIN pg_database d ON d.datname = current_database()
    WHERE r.rolname = current_user AND r.rolname = session_user
      AND r.rolcanlogin AND NOT (
          r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls
      )
      AND d.datdba <> r.oid
      AND NOT has_database_privilege(r.oid, d.oid, 'CREATE,TEMPORARY')
      AND NOT EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid)
      AND EXISTS (
          SELECT 1 FROM pg_stat_ssl WHERE pid = pg_backend_pid() AND ssl
      )
), allowed(schema_name, relation_name, readable, insertable, updatable) AS (
    VALUES
      ('system', 'outbox',
       ARRAY['id','topic','payload','dispatched_at']::text[], ARRAY[]::text[], ARRAY['dispatched_at']::text[]),
      ('worker_job', 'dispatch_settings', ARRAY['key','value']::text[], ARRAY[]::text[], ARRAY[]::text[]),
      ('worker_job', 'control',
       ARRAY['singleton','owner']::text[], ARRAY[]::text[], ARRAY['lock_marker']::text[]),
      ('worker_job', 'jobs',
       ARRAY['kind','key','outbox_id','payload','state','terminal_code']::text[],
       ARRAY['kind','key','outbox_id','payload','state','terminal_code','finished_at']::text[], ARRAY[]::text[]),
      ('worker_job', 'rejected',
       ARRAY['outbox_id','code']::text[], ARRAY['outbox_id','code']::text[], ARRAY[]::text[])
), domain_schema AS (
    SELECT oid, nspname, nspowner FROM pg_namespace
    WHERE left(nspname, 3) <> 'pg_' AND nspname <> 'information_schema'
)
SELECT EXISTS (
    SELECT FROM login r
    WHERE NOT EXISTS (
        SELECT FROM domain_schema n
        WHERE n.nspowner = r.oid OR has_schema_privilege(r.oid, n.oid, 'CREATE')
    )
    AND NOT EXISTS (
        SELECT FROM pg_proc p JOIN domain_schema n ON p.pronamespace = n.oid
        WHERE p.proowner = r.oid OR
              (p.prosecdef AND has_function_privilege(r.oid, p.oid, 'EXECUTE'))
    )
    AND NOT EXISTS (
        SELECT FROM pg_class c JOIN domain_schema n ON c.relnamespace = n.oid
        LEFT JOIN allowed a ON (n.nspname, c.relname) = (a.schema_name, a.relation_name)
        WHERE c.relowner = r.oid OR CASE
            WHEN c.relkind = 'S' THEN has_sequence_privilege(r.oid, c.oid, 'USAGE,SELECT,UPDATE')
            WHEN c.relkind IN ('r','p','v','m','f') THEN
                has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
                OR EXISTS (
                    SELECT FROM pg_attribute att
                    WHERE att.attrelid = c.oid AND att.attnum > 0 AND NOT att.attisdropped
                      AND (
                        has_column_privilege(r.oid, c.oid, att.attnum, 'REFERENCES')
                        OR (has_column_privilege(r.oid, c.oid, att.attnum, 'SELECT')
                            AND NOT coalesce(att.attname::text = ANY(a.readable), false))
                        OR (has_column_privilege(r.oid, c.oid, att.attnum, 'INSERT')
                            AND NOT coalesce(att.attname::text = ANY(a.insertable), false))
                        OR (has_column_privilege(r.oid, c.oid, att.attnum, 'UPDATE')
                            AND NOT coalesce(att.attname::text = ANY(a.updatable), false))
                      )
                )
            ELSE false END
    )
)
