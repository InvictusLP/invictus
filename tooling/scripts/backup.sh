#!/bin/sh
# backup.sh: one backup of the database, taken from the running Postgres container and copied off the host. Fails (non-zero)
# at the first step that does not hold, so a scheduler sees it:
#   1. pg_dump (custom format, one snapshot) to $BACKUP_DIR/invictus-<UTC stamp>.dump, mode 600;
#   2. pg_restore --list reads the archive back, so a truncated dump fails here, not at restore time;
#   3. a sha256 file beside it;
#   4. both files are copied to $BACKUP_REMOTE with rclone, which compares size and hash after the copy;
#   5. files older than $BACKUP_KEEP_DAYS are deleted, on the host and at the remote.
# BACKUP_REMOTE is an rclone destination: for production an encrypted remote (rclone `crypt`, whose passwords are in the
# rclone config file named by RCLONE_CONFIG, mode 600, never in this repository), or a directory path. The password of
# the database is read inside its container from the secret file, so it is on no command line.
set -eu
umask 077
here=$(cd "$(dirname "$0")" && pwd)
root=$here/../..
# rclone v1.75.2 (released 2026-10-09), by digest.
rclone_image=rclone/rclone@sha256:2687085f718d3c628f7fdfb77c52a1d344332aed543110bb88088f2c70d43eb5
container=${BACKUP_POSTGRES_CONTAINER:-invictus-app-postgres-1}
dir=${BACKUP_DIR:-$root/.backups}
remote=${BACKUP_REMOTE:?set BACKUP_REMOTE: where the backup is copied off the host}
keep_days=${BACKUP_KEEP_DAYS:?set BACKUP_KEEP_DAYS: how many days a backup is kept}
case "$keep_days" in '' | *[!0-9]*) echo "BACKUP_KEEP_DAYS must be a whole number of days" >&2; exit 2 ;; esac
mkdir -p "$dir"
dir=$(cd "$dir" && pwd)

# rclone in its image: the host's directory and, for a plain-path remote, that path are mounted; the config is read-only.
rclone() {
  set -- docker run --rm -v "$dir:/backups" ${RCLONE_CONFIG:+-v "$RCLONE_CONFIG:/config/rclone/rclone.conf:ro"} \
    ${remote_dir:+-v "$remote_dir:$remote_dir"} "$rclone_image" "$@"
  "$@"
}
remote_dir=
case "$remote" in /*) mkdir -p "$remote"; remote_dir=$remote ;; esac

stamp=$(date -u +%Y%m%dT%H%M%SZ)
name=invictus-$stamp.dump
# A step that fails leaves no half-written dump behind.
trap 'rm -f "$dir/$name.partial"' EXIT
docker exec "$container" sh -c 'PGPASSWORD=$(cat /run/secrets/postgres 2>/dev/null) exec pg_dump -h 127.0.0.1 -U postgres -Fc invictus' \
  > "$dir/$name.partial"
docker exec -i "$container" pg_restore --list < "$dir/$name.partial" > /dev/null
mv "$dir/$name.partial" "$dir/$name"
(cd "$dir" && sha256sum "$name" > "$name.sha256" && sha256sum -c "$name.sha256" > /dev/null)
rclone copyto "/backups/$name" "$remote/$name"
rclone copyto "/backups/$name.sha256" "$remote/$name.sha256"
find "$dir" -maxdepth 1 -name 'invictus-*' -mtime +"$keep_days" -delete
rclone delete "$remote" --min-age "${keep_days}d" --include 'invictus-*'
echo "backup $name $(wc -c < "$dir/$name") bytes $(cut -d' ' -f1 "$dir/$name.sha256") copied to $remote"
