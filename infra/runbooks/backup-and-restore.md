<!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:1168da45ea160e0aefcb3464ee2b4e0a64fc4c5bc5f5322aebd5a15bc2768b90 -->

# Back up and restore the database

`tooling/scripts/backup.sh` takes a custom-format `pg_dump` of the running Postgres (one snapshot), reads the archive back
with `pg_restore --file=/dev/null`, writes its sha256 and copies both, encrypted, to an S3-compatible bucket with
rclone (an
`rclone crypt` remote over the bucket: contents and names are ciphertext, and rclone compares size and hash after the copy).
Every run goes to `daily/`, a Sunday run also to `weekly/`; `daily/` keeps 7 days and `weekly/` 28 days (7 daily and 4
weekly), the host's spool 7 days. The dump is run as the superuser inside the container, with the password read from its
secret file there: it is on no command line. The provider is not named anywhere in the code: any S3-compatible endpoint
works.

## Set up (once, on the server)

1. Create the bucket and an access key limited to it. Write three files in the checkout's `.secrets/` (mode 700 directory,
   mode 600 files): `backup_s3_access_key_id`, `backup_s3_secret_access_key` and `backup_encryption_password` (a long random
   value). Keep the encryption password where the team keeps recovery secrets, **off this host**: without it no backup can
   be read.
2. `/etc/invictus/backup.env` (mode 600): `BACKUP_S3_ENDPOINT=https://…` and `BACKUP_S3_BUCKET=…`.
3. Copy `infra/backup/invictus-backup.service` and `.timer` to `/etc/systemd/system/`, set `WorkingDirectory` to the
   checkout, then `systemctl enable --now invictus-backup.timer`. The timer runs daily at 03:17 UTC and once at boot
   if the host missed it.

## Check

- `systemctl list-timers invictus-backup.timer` shows the next run; `systemctl status invictus-backup` and
  `journalctl -u invictus-backup` show the last one. A failed backup exits non-zero and leaves no `.partial` file.
- Each backup has a `.sha256` beside it: `cd <BACKUP_DIR> && sha256sum -c invictus-<stamp>.dump.sha256`.
- Nothing alerts on a missed backup yet: look at the timer after a deploy and weekly.

## Restore

Rehearse with `tooling/scripts/restore-drill.sh <dump>`: it checks the checksum, starts a throwaway Postgres from the image
and `roles.sql` of `infra/compose/compose-base.yaml`, runs `timescaledb_pre_restore()`, `pg_restore --exit-on-error`,
`timescaledb_post_restore()`, prints the seconds taken and a fingerprint (row count and an order-independent hash) of every
table, and with `DRILL_SOURCE=<container>` compares them with a live database that is not being written.

A real restore, into a new environment, is the same three steps in its own Postgres:

1. `sh tooling/scripts/backup.sh list` names what the bucket holds;
   `sh tooling/scripts/backup.sh fetch daily/<file> <dir>` downloads a dump and its `.sha256` decrypted and verifies
   the checksum, and stops if it does not match.
2. Start only Postgres on an empty volume (`production-up.sh postgres`): the init runs `roles.sql`.
3. Set `container` to the new Postgres container name and `dump` to the host path fetched in step 1, then run
   these commands on the host. Each reads the password inside the container, as `backup.sh` does; `docker exec -i`
   streams the host dump into `pg_restore`:

   ```sh
   docker exec "$container" sh -c 'PGPASSWORD=$(cat /run/secrets/postgres) exec psql -h 127.0.0.1 -U postgres -d invictus -v ON_ERROR_STOP=1 -qc "SELECT timescaledb_pre_restore()"'
   docker exec -i "$container" sh -c 'PGPASSWORD=$(cat /run/secrets/postgres) exec pg_restore -h 127.0.0.1 -U postgres -d invictus --exit-on-error -Fc' < "$dump"
   docker exec "$container" sh -c 'PGPASSWORD=$(cat /run/secrets/postgres) exec psql -h 127.0.0.1 -U postgres -d invictus -v ON_ERROR_STOP=1 -qc "SELECT timescaledb_post_restore()"'
   ```

4. Give each app role `LOGIN` and its password from the secret store (`ALTER ROLE`): roles are not in the dump. Then
   start the apps.

`pg_dump` warns about circular foreign keys in TimescaleDB's own catalog table `continuous_agg`; the pre/post restore
calls are what make that restore work, and the drill shows it does.

## What a restore loses

Up to one backup interval of writes: the dump is one consistent snapshot, and nothing archives the log between dumps. The
targets for v1.0.0 are a data loss of at most 24 h (the daily interval) and a restore within 2 h; the drill measures the
second.

<!-- /coderabbit-ai-generated:v1 -->