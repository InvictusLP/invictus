#!/bin/sh
# backup.sh [list | fetch <daily|weekly>/<file> <dir>]
# With no argument: one backup of the database, taken from the running Postgres container and copied off the host, encrypted,
# to an S3-compatible bucket. Fails (non-zero) at the first step that does not hold, so a scheduler sees it:
#   1. pg_dump (custom format, one snapshot) to $BACKUP_DIR/invictus-<UTC stamp>.dump, mode 600;
#   2. pg_restore --file=/dev/null reads the full archive back, so a truncated dump fails here, not at restore time;
#   3. a sha256 file beside it;
#   4. both are copied with rclone to daily/ in the bucket, and on a Sunday (UTC) also to weekly/, through an rclone
#      `crypt` remote (file contents and names encrypted before they leave the host); rclone compares size and hash;
#   5. daily/ keeps 7 days and weekly/ 28 days, the host's spool 7 days.
# Environment: BACKUP_S3_ENDPOINT (an https URL), BACKUP_S3_BUCKET, and these files in $BACKUP_SECRETS_DIR (default
# .secrets/, mode 700): backup_s3_access_key_id, backup_s3_secret_access_key, backup_encryption_password. The rclone
# config made from them is written to a private temporary directory and removed on exit; no secret is on a command line.
# The database password is read inside its container from its secret file.
# `list` prints what daily/ and weekly/ hold; `fetch` copies a dump and its .sha256 into <dir> (decrypted), for a restore.
set -eu
umask 077
here=$(cd "$(dirname "$0")" && pwd)
root=$here/../..
# rclone v1.75.2 (released 2026-10-09), by digest.
rclone_image=rclone/rclone@sha256:2687085f718d3c628f7fdfb77c52a1d344332aed543110bb88088f2c70d43eb5
container=${BACKUP_POSTGRES_CONTAINER:-invictus-app-postgres-1}
endpoint=${BACKUP_S3_ENDPOINT:?set BACKUP_S3_ENDPOINT: the S3-compatible endpoint}
case "$endpoint" in
  https://?*) ;;
  *) echo 'BACKUP_S3_ENDPOINT must use HTTPS' >&2; exit 1 ;;
esac
# Reject whitespace (including config-injecting newlines) and empty authorities.
case "$endpoint" in
  *[[:space:]]* | https:///* | https://\?* | https://\#*)
    echo 'invalid BACKUP_S3_ENDPOINT' >&2; exit 1 ;;
esac
bucket=${BACKUP_S3_BUCKET:?set BACKUP_S3_BUCKET: the bucket the backups go to}
secrets=${BACKUP_SECRETS_DIR:-$root/.secrets}
dir=${BACKUP_DIR:-$root/.backups}
daily_days=7
weekly_days=28
for file in backup_s3_access_key_id backup_s3_secret_access_key backup_encryption_password; do
  [ -s "$secrets/$file" ] || { echo "missing secret file: $secrets/$file" >&2; exit 1; }
done
mkdir -p "$dir"
dir=$(cd "$dir" && pwd)
work=$(mktemp -d)
stamp=$(date -u +%Y%m%dT%H%M%SZ)
name=invictus-$stamp-${work##*/}.dump
# A step that fails leaves no half-written dump and no secret behind.
trap 'rm -rf "$work" "$dir/$name.partial"' EXIT

mount=ro
rclone() {
  docker run --rm -v "$dir:/backups:$mount" -v "$work:/config/rclone" "$rclone_image" "$@"
}
# The crypt remote needs its password obscured; the S3 remote is plain. Both in one config file, mode 600.
{
  echo '[s3]'
  echo 'type = s3'
  echo 'provider = Other'
  echo "endpoint = $endpoint"
  echo "access_key_id = $(cat "$secrets/backup_s3_access_key_id")"
  echo "secret_access_key = $(cat "$secrets/backup_s3_secret_access_key")"
  echo '[enc]'
  echo 'type = crypt'
  echo "remote = s3:$bucket/invictus"
  echo "password = $(docker run --rm -i "$rclone_image" obscure - < "$secrets/backup_encryption_password")"
} > "$work/rclone.conf"
chmod 600 "$work/rclone.conf"

case "${1:-backup}" in
  list)
    rclone lsf enc:daily > "$work/daily"
    sed 's|^|daily/|' "$work/daily"
    rclone lsf enc:weekly > "$work/weekly"
    sed 's|^|weekly/|' "$work/weekly"
    exit 0
    ;;
  fetch)
    from=${2:?usage: backup.sh fetch <daily|weekly>/<file> <dir>}
    to=${3:?usage: backup.sh fetch <daily|weekly>/<file> <dir>}
    case "$from" in daily/invictus-*.dump | weekly/invictus-*.dump) ;; *) echo "not a backup: $from" >&2; exit 2 ;; esac
    mkdir -p "$to"
    dir=$(cd "$to" && pwd)
    mount=rw
    rclone copyto "enc:$from" "/backups/$(basename "$from")"
    rclone copyto "enc:$from.sha256" "/backups/$(basename "$from").sha256"
    (cd "$dir" && sha256sum -c "$(basename "$from").sha256")
    exit 0
    ;;
  backup) ;;
  *) echo "usage: backup.sh [list | fetch <daily|weekly>/<file> <dir>]" >&2; exit 2 ;;
esac

docker exec "$container" sh -c 'PGPASSWORD=$(cat /run/secrets/postgres 2>/dev/null) exec pg_dump -h 127.0.0.1 -U postgres -Fc invictus' \
  > "$dir/$name.partial"
docker exec -i "$container" pg_restore --file=/dev/null < "$dir/$name.partial" > /dev/null
mv "$dir/$name.partial" "$dir/$name"
(cd "$dir" && sha256sum "$name" > "$name.sha256" && sha256sum -c "$name.sha256" > /dev/null)

# BACKUP_WEEKDAY (1 to 7, Monday first) replaces today's weekday, for a drill of the weekly copy.
tiers=daily
[ "${BACKUP_WEEKDAY:-$(date -u +%u)}" = 7 ] && tiers="daily weekly"
for tier in $tiers; do
  rclone copyto "/backups/$name" "enc:$tier/$name"
  rclone copyto "/backups/$name.sha256" "enc:$tier/$name.sha256"
done
find "$dir" -maxdepth 1 -name 'invictus-*' -mtime +"$daily_days" -delete
rclone delete enc:daily --min-age "${daily_days}d" --include 'invictus-*'
rclone delete enc:weekly --min-age "${weekly_days}d" --include 'invictus-*'
echo "backup $name $(wc -c < "$dir/$name") bytes $(cut -d' ' -f1 "$dir/$name.sha256") copied to $bucket (${tiers})"
