-- Only a non-owner, read-only login over the already verified TLS connection is admitted.
WITH required(relation) AS (
    VALUES ('network.chains'), ('network.heads'), ('network.rpc_health'),
           ('asset.tokens'), ('asset.prices'), ('asset.fiat_rates'), ('system.settings')
)
SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles r
    JOIN pg_catalog.pg_database d ON d.datname = pg_catalog.current_database()
    WHERE r.rolname::text = $1 AND d.datname::text = $2
        AND r.rolname = current_user AND r.rolname = session_user
        AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb
            OR r.rolreplication OR r.rolbypassrls)
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid)
        AND d.datdba <> r.oid
        AND NOT pg_catalog.has_database_privilege(r.oid, d.oid, 'CREATE,TEMPORARY')
        AND EXISTS (
            SELECT 1 FROM pg_catalog.pg_stat_ssl
            WHERE pid = pg_catalog.pg_backend_pid() AND ssl
        )
        AND NOT EXISTS (
            SELECT 1 FROM required t
            WHERE NOT coalesce(
                pg_catalog.has_table_privilege(r.oid, pg_catalog.to_regclass(t.relation), 'SELECT'),
                false
            )
        )
        AND pg_catalog.has_schema_privilege(r.oid, 'network', 'USAGE')
        AND pg_catalog.has_schema_privilege(r.oid, 'asset', 'USAGE')
        AND pg_catalog.has_schema_privilege(r.oid, 'system', 'USAGE')
        AND NOT EXISTS (
            SELECT 1 FROM pg_catalog.pg_namespace n
            WHERE left(n.nspname, 3) <> 'pg_' AND n.nspname <> 'information_schema'
                AND (n.nspowner = r.oid OR pg_catalog.has_schema_privilege(r.oid, n.oid, 'CREATE'))
        )
        AND NOT EXISTS (
            SELECT 1 FROM pg_catalog.pg_class c
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE left(n.nspname, 3) <> 'pg_' AND n.nspname <> 'information_schema'
                AND (c.relowner = r.oid OR CASE
                    WHEN c.relkind = 'S' THEN pg_catalog.has_sequence_privilege(r.oid, c.oid, 'USAGE,UPDATE')
                    WHEN c.relkind IN ('r','p','v','m','f') THEN
                        pg_catalog.has_table_privilege(r.oid, c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
                        OR pg_catalog.has_any_column_privilege(r.oid, c.oid, 'INSERT,UPDATE,REFERENCES')
                    ELSE false END)
        )
        AND NOT EXISTS (
            SELECT 1 FROM pg_catalog.pg_proc p
            JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
            WHERE left(n.nspname, 3) <> 'pg_' AND n.nspname <> 'information_schema'
                AND (p.proowner = r.oid OR
                    (p.prosecdef AND pg_catalog.has_function_privilege(r.oid, p.oid, 'EXECUTE')))
        )
)
