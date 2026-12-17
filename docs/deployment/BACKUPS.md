# Database backups

Recete's data lives in one Supabase Postgres database (schemas `public`,
`shopify`, plus Supabase's own `auth`, `storage`, ...). Two layers protect it:

1. **Supabase's own backups** (Dashboard -> Database -> Backups). What is kept
   depends on the plan; check it there rather than assuming.
2. **Our encrypted off-site backup**: a daily `pg_dump` of the whole database,
   encrypted with gpg, uploaded with rclone to storage we control, kept 14
   days. It does not depend on the Supabase account still being reachable.

Files: `scripts/backup/backup-db.sh` (the job),
`scripts/backup/recete-backup.service` + `recete-backup.timer` (systemd),
`scripts/backup/backup.env.example` (settings).

## Install (once, on the droplet, as root)

Nothing in the deploy installs this; do it by hand.

1. Tools. `pg_dump` must be at least the server's Postgres major version
   (Dashboard -> Settings -> Infrastructure):
   ```bash
   apt-get install -y gnupg rclone
   # pg_dump from the PGDG repo, matching the server major (17 shown):
   apt-get install -y postgresql-client-17
   pg_dump --version
   ```
2. Off-site storage: create a bucket (Backblaze B2, S3, R2, ...) in an account
   separate from the droplet's, with a key limited to that bucket, then
   `rclone config` and add a remote (e.g. `offsite`). Check:
   `rclone lsd offsite:`.
3. Secrets:
   ```bash
   install -d -m 700 /etc/recete
   install -m 600 /root/retetionai/scripts/backup/backup.env.example /etc/recete/backup.env
   openssl rand -base64 48   # paste as BACKUP_ENCRYPTION_KEY
   vi /etc/recete/backup.env # set BACKUP_ENCRYPTION_KEY, RCLONE_REMOTE
   ```
   **Store the encryption key in the team password manager too.** Without it no
   backup can be restored, and it must survive losing the droplet.
   `DATABASE_URL` is read from `/root/retetionai/.env`. It must be a direct or
   session-pooler URL (port 5432); set `BACKUP_DATABASE_URL` in
   `/etc/recete/backup.env` if the app's URL is the transaction pooler.
4. Units:
   ```bash
   cp /root/retetionai/scripts/backup/recete-backup.{service,timer} /etc/systemd/system/
   systemctl daemon-reload
   systemctl start recete-backup.service      # first run now
   journalctl -u recete-backup.service -n 50  # expect "Backup complete"
   systemctl enable --now recete-backup.timer
   systemctl list-timers recete-backup.timer
   ```
5. Optional: set `BACKUP_HEALTHCHECK_URL` (e.g. a healthchecks.io check, daily
   period) so a backup that stops running raises an alert.

The unit files reference `/root/retetionai`; adjust if the checkout moves.

## Restore drill (monthly; never against production)

Restores into a scratch database, so it is safe to practise.

```bash
# 1. Pick a backup and fetch it
rclone lsl offsite:recete-backups/db | sort -k2,3 | tail -3
rclone copy offsite:recete-backups/db/recete-db-<STAMP>.dump.gpg /tmp/restore/
rclone copy offsite:recete-backups/db/recete-db-<STAMP>.dump.gpg.sha256 /tmp/restore/
cd /tmp/restore && sha256sum -c recete-db-<STAMP>.dump.gpg.sha256

# 2. Decrypt (prompts for the key; or --passphrase-fd 0 < keyfile)
gpg --decrypt --output recete.dump recete-db-<STAMP>.dump.gpg
pg_restore --list recete.dump | head        # sanity: the TOC is readable

# 3. Restore into a scratch Postgres (local docker shown)
docker run -d --name restore-test -e POSTGRES_PASSWORD=x -p 55432:5432 postgres:17
pg_restore --dbname=postgres://postgres:x@localhost:55432/postgres \
  --no-owner --no-privileges --schema=public --schema=shopify recete.dump
# Supabase-managed schemas (auth, storage, extensions) and their roles do not
# exist in plain Postgres; errors about them are expected in the drill.

# 4. Check it
psql postgres://postgres:x@localhost:55432/postgres -c \
  "select (select count(*) from public.merchants) merchants,
          (select count(*) from public.users) users,
          (select max(applied_at) from public._migrations) last_migration;"

# 5. Clean up: the dump holds customer personal data
docker rm -f restore-test && rm -rf /tmp/restore
```

Record the date, backup used and row counts in the agent-memory daily note.

## Real restore (production incident)

1. Stop writers: `pm2 stop api workers shopify-shell wa-worker`.
2. Prefer Supabase's own restore / PITR if it covers the point in time needed.
3. Otherwise restore our dump into a **new** Supabase project (never over the
   damaged one first), with `pg_restore --no-owner --no-privileges
   --schema=public --schema=shopify`, verify, then point `DATABASE_URL` and the
   Supabase keys in `/root/retetionai/.env` at it and
   `pm2 startOrReload ecosystem.config.cjs --update-env`.
4. Data written after the backup's timestamp is lost; note the window.

## Retention

Remote: 14 days (`BACKUP_RETENTION_DAYS`), pruned by the job itself after each
successful upload. Local copies in `/var/backups/recete`: 2 days. For longer
history, add object-lock or lifecycle rules on the bucket.
