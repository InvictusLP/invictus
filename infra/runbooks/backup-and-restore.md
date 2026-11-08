# Back up and restore the database

`tooling/scripts/backup.sh` takes a custom-format `pg_dump` of the running Postgres (one snapshot), reads the archive back
with `pg_restore --list`, writes its sha256, copies both to `BACKUP_REMOTE` with rclone (which compares size and hash) and
deletes what is older than `BACKUP_KEEP_DAYS` on the host and at the remote. The dump is run as the superuser inside the
container, with the password read from its secret file there: it is on no command line.

## Set up (once, on the server)

1. Create the off-host destination as an rclone `crypt` remote over the storage you chose (`rclone config`), so the
   storage holds only encrypted files. Keep the config file at `/etc/invictus/rclone.conf` (mode 600), and keep its two
   passwords where the team keeps recovery secrets, **off this host**: without them no backup can be read.
2. `/etc/invictus/backup.env` (mode 600): `BACKUP_REMOTE=<remote>:<path>`, `BACKUP_KEEP_DAYS=<days>` and
   `RCLONE_CONFIG=/etc/invictus/rclone.conf`. The retention is the operator's decision; the script has no default.
3. Copy `infra/backup/invictus-backup.service` and `.timer` to `/etc/systemd/system/`, set `WorkingDirectory` to the
   checkout, then `systemctl enable --now invictus-backup.timer`. The timer runs daily at 03:17 UTC (a decision, not a
   measured need) and once at boot if the host missed it.

## Check

- `systemctl list-timers invictus-backup.timer` shows the next run; `systemctl status invictus-backup` and
  `journalctl -u invictus-backup` show the last one. A failed backup exits non-zero and leaves no `.partial` file.
- Each backup has a `.sha256` beside it: `cd <BACKUP_DIR> && sha256sum -c invictus-<stamp>.dump.sha256`.
- Nothing alerts on a missed backup yet: look at the timer after a deploy and weekly.

## Restore

Rehearse with `tooling/scripts/restore-drill.sh <dump>`: it checks the checksum, starts a throwaway Postgres from the image
and `roles.sql` of `infra/compose/base.yaml`, runs `timescaledb_pre_restore()`, `pg_restore --exit-on-error`,
`timescaledb_post_restore()`, prints the seconds taken and a fingerprint (row count and an order-independent hash) of every
table, and with `DRILL_SOURCE=<container>` compares them with a live database that is not being written.

A real restore, into a new environment, is the same three steps in its own Postgres:

1. Fetch the dump and its `.sha256` from the remote with the same rclone config (`rclone copyto <remote>:<path>/<file> .`
   decrypts), and verify the checksum. Stop if it does not match.
2. Start only Postgres on an empty volume (`production-up.sh postgres`): the init runs `roles.sql`.
3. In the container: `SELECT timescaledb_pre_restore()`, `pg_restore -d invictus --exit-on-error -Fc < <dump>`, then
   `SELECT timescaledb_post_restore()`, as the drill does, reading the password as `backup.sh` does.
4. Give each app role `LOGIN` and its password from the secret store (`ALTER ROLE`): roles are not in the dump. Then
   start the apps.

`pg_dump` warns about circular foreign keys in TimescaleDB's own catalog table `continuous_agg`; the pre/post restore
calls are what make that restore work, and the drill shows it does.

## What a restore loses

Up to one backup interval of writes: the dump is one consistent snapshot, and nothing archives the log between dumps. The
backup interval and the retention are decisions the owner has not set as targets.
