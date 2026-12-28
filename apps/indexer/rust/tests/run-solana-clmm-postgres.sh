#!/usr/bin/env bash
# Run from the workspace root with PostgreSQL binaries on PATH or PG_BINDIR set.
set -euo pipefail

PG_BINDIR=${PG_BINDIR:-$(pg_config --bindir)}
PG_SHAREDIR=${PG_SHAREDIR:-$(pg_config --sharedir)}
root=$(mktemp -d "${INVICTUS_CLMM_PG_TMPDIR:-${TMPDIR:-/tmp}}/clmm-pg.XXXXXXXX")
trap '"$PG_BINDIR/pg_ctl" -D "$root/data" -m fast -w stop >/dev/null 2>&1 || true' EXIT
suffix=${root##*.}
database="invictus_clmm_${suffix,,}"
port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
export INVICTUS_CLMM_PG_ROOT="$root" INVICTUS_CLMM_PG_PORT="$port" INVICTUS_CLMM_PG_USER="$(id -un)"
"$PG_BINDIR/initdb" -L "$PG_SHAREDIR" -D "$root/data" --no-locale -E UTF8 \
  --auth-local=reject --auth-host=trust > "$root/initdb.log"
options="-c listen_addresses=127.0.0.1 -c port=$port -c unix_socket_directories='' -c jit=off"
ctl() { "$PG_BINDIR/pg_ctl" -D "$root/data" -l "$root/postgres.log" -w "$@"; }
ctl start -o "$options"
"$PG_BINDIR/createdb" -h 127.0.0.1 -p "$port" "$database"
verify() {
  INVICTUS_CLMM_PG_PHASE="$1" cargo test --offline --locked -p invictus-indexer \
    --features solana-clmm-rpc --test solana_clmm_postgres -- --ignored --nocapture
}
start_time() {
  "$PG_BINDIR/psql" -X -h 127.0.0.1 -p "$port" -d "$database" -Atc 'SELECT pg_postmaster_start_time()'
}
before=$(start_time)
verify write
ctl stop -m fast
ctl start -o "$options"
after=$(start_time)
test "$before" != "$after"
printf 'PostgreSQL postmaster start time changed from %s to %s\n' "$before" "$after"
verify read
if [[ "${INVICTUS_VERIFY_CLMM_API:-0}" == 1 ]]; then
  cargo test --offline --locked -p invictus-api --features solana-clmm-read \
    --test solana_clmm_candles -- --ignored --nocapture
fi
