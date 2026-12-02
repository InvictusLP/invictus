#!/bin/sh
# restore-drill.sh <dump-file>: restores a backup into a fresh, throwaway Postgres (the image and the role bootstrap
# of infra/compose/compose-base.yaml) and prints the time it took and a fingerprint of every table. Fails (non-zero) when the
# checksum file does not match, the restore reports an error or a table is missing. A real restore is the same
# steps, into the new environment's database. Docker must run; nothing of the running stack is touched.
#   restore-drill.sh .backups/invictus-<stamp>.dump           # restore, verify the checksum, print the fingerprint
#   DRILL_SOURCE=<container> restore-drill.sh <dump-file>     # also compare it with that live database (idle: local)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$here/../..
dump=${1:?usage: restore-drill.sh <dump-file>}
[ -f "$dump" ] || { echo "no such file: $dump" >&2; exit 1; }
dump=$(cd "$(dirname "$dump")" && pwd)/$(basename "$dump")
(cd "$(dirname "$dump")" && sha256sum -c "$(basename "$dump").sha256" > /dev/null) || { echo "checksum does not match: $dump" >&2; exit 1; }
image=$(sed -n 's|^ *image: *\(timescale/timescaledb:[^ ]*\) *$|\1|p' "$root/infra/compose/compose-base.yaml" | head -1)
[ -n "$image" ] || { echo "no Postgres image in infra/compose/compose-base.yaml" >&2; exit 1; }

# One query per user table: its name, its row count and an order-independent hash of its rows.
# shellcheck disable=SC2016
fingerprint='SELECT format($f$SELECT %L, count(*), md5(coalesce(string_agg(md5(x::text), %L ORDER BY md5(x::text)), %L)) FROM %s x$f$,
  schemaname || $q$.$q$ || tablename, $q$$q$, $q$$q$, format($q$%I.%I$q$, schemaname, tablename))
  FROM pg_tables WHERE schemaname NOT IN ($q$pg_catalog$q$, $q$information_schema$q$) AND schemaname NOT LIKE $q$%timescaledb%$q$
  ORDER BY schemaname, tablename \gexec'

# Each startup phase has at most 120 probes, each with a one-second connection timeout.
wait_for_postgres() {
  attempts=0
  while [ "$attempts" -lt 120 ]; do
    if [ "$(docker inspect -f '{{.State.Running}}' "$container")" != true ]; then
      echo "Postgres container $container is not running" >&2
      return 1
    fi
    if docker exec "$container" pg_isready -t 1 -h 127.0.0.1 -U postgres -d invictus > /dev/null 2>&1; then
      return 0
    fi
    attempts=$((attempts + 1))
    sleep 1
  done
  echo "Postgres readiness timed out after 120 attempts: $container" >&2
  return 1
}

container=drill-$$
trap 'docker rm -f "$container" > /dev/null 2>&1 || true' EXIT
docker run -d --name "$container" -e POSTGRES_DB=invictus -e POSTGRES_HOST_AUTH_METHOD=trust -e TIMESCALEDB_TELEMETRY=off \
  -v "$root/packages/db/bootstrap/roles.sql:/docker-entrypoint-initdb.d/100_roles.sql:ro" "$image" > /dev/null
wait_for_postgres
# The entrypoint restarts Postgres once after its init scripts: wait for the second start.
sleep 3
wait_for_postgres

started=$(date +%s)
docker exec "$container" psql -h 127.0.0.1 -U postgres -d invictus -v ON_ERROR_STOP=1 -qc 'SELECT timescaledb_pre_restore()' > /dev/null
docker exec -i "$container" pg_restore -h 127.0.0.1 -U postgres -d invictus --exit-on-error -Fc < "$dump"
docker exec "$container" psql -h 127.0.0.1 -U postgres -d invictus -v ON_ERROR_STOP=1 -qc 'SELECT timescaledb_post_restore()' > /dev/null
finished=$(date +%s)
echo "restored $(basename "$dump") in $((finished - started)) s"

restored=$(echo "$fingerprint" | docker exec -i "$container" psql -h 127.0.0.1 -U postgres -d invictus -v ON_ERROR_STOP=1 -At)
[ -n "$restored" ] || { echo "the restored database has no table" >&2; exit 1; }
printf '%s\n' "$restored"
if [ -n "${DRILL_SOURCE:-}" ]; then
  source=$(echo "$fingerprint" | docker exec -i "$DRILL_SOURCE" psql -h 127.0.0.1 -U postgres -d invictus -v ON_ERROR_STOP=1 -At)
  [ "$source" = "$restored" ] || { echo "the restored tables differ from $DRILL_SOURCE" >&2; exit 1; }
  echo "every table matches $DRILL_SOURCE ($(printf '%s\n' "$restored" | wc -l) tables)"
fi
