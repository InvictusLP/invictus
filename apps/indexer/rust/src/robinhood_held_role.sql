-- A dedicated local scratch login; the sole admitted table is the held receipt.
WITH login AS (
    SELECT r.oid
    FROM pg_roles r JOIN pg_database d ON d.datname=current_database()
    WHERE r.rolname='archive_observer' AND r.rolname=current_user AND r.rolname=session_user
      AND d.datname='invictus_archive_fixture' AND r.rolcanlogin AND d.datdba<>r.oid
      AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
      AND NOT EXISTS(SELECT FROM pg_auth_members m WHERE m.member=r.oid)
      AND NOT has_database_privilege(r.oid,d.oid,'CREATE,TEMPORARY')
), application_namespace AS (
    SELECT oid,nspname,nspowner FROM pg_namespace
    WHERE left(nspname,3)<>'pg_' AND nspname<>'information_schema'
), target AS (
    SELECT c.oid,n.oid AS nsp
    FROM pg_class c JOIN application_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='held_archive' AND c.relname='observation'
      AND c.relkind='r' AND NOT(c.relrowsecurity OR c.relispartition OR c.relhasrules)
      AND NOT EXISTS(SELECT FROM pg_inherits i WHERE i.inhparent=c.oid OR i.inhrelid=c.oid)
      AND NOT EXISTS(SELECT FROM pg_trigger t WHERE t.tgrelid=c.oid)
)
SELECT host(inet_server_addr())='127.0.0.1' AND host(inet_client_addr())='127.0.0.1'
   AND inet_server_port()=$2 AND current_setting('server_version_num')='170012'
   AND current_setting('invictus.robinhood_fixture',true) IS NOT DISTINCT FROM $1::text
   AND NOT pg_is_in_recovery()
   AND EXISTS(
       SELECT FROM login r CROSS JOIN target t
       WHERE has_schema_privilege(r.oid,t.nsp,'USAGE')
         AND has_table_privilege(r.oid,t.oid,'SELECT')
         AND has_table_privilege(r.oid,t.oid,'INSERT')
         AND NOT EXISTS(
             SELECT FROM application_namespace n
             WHERE n.nspowner=r.oid OR has_schema_privilege(r.oid,n.oid,'CREATE')
                OR (n.oid<>t.nsp AND has_schema_privilege(r.oid,n.oid,'USAGE'))
         )
         AND NOT EXISTS(
             SELECT FROM pg_proc p JOIN application_namespace n ON n.oid=p.pronamespace
             WHERE p.proowner=r.oid OR (p.prosecdef AND has_function_privilege(r.oid,p.oid,'EXECUTE'))
         )
         AND NOT EXISTS(
             SELECT FROM pg_class c JOIN application_namespace n ON n.oid=c.relnamespace
             WHERE c.relowner=r.oid OR CASE
                WHEN c.relkind='S' THEN has_sequence_privilege(r.oid,c.oid,'USAGE,SELECT,UPDATE')
                WHEN c.relkind IN ('r','p','m','v','f') THEN
                     has_table_privilege(r.oid,c.oid,'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
                     OR has_any_column_privilege(r.oid,c.oid,'UPDATE,REFERENCES')
                     OR (c.oid<>t.oid AND has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT'))
                ELSE false END
         )
   )
