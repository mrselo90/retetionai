#!/usr/bin/env bash
# Encrypted off-site backup of the Recete Postgres database (Supabase).
#
# Dumps the whole database DATABASE_URL points at (public, shopify and every
# other schema) in pg_dump custom format, encrypts it with gpg (AES-256,
# symmetric, passphrase BACKUP_ENCRYPTION_KEY), uploads it with rclone to
# RCLONE_REMOTE, and deletes remote and local copies older than the retention.
# The plaintext dump never touches disk.
#
# Run by scripts/backup/recete-backup.{service,timer}; see
# docs/deployment/BACKUPS.md for install and the restore drill.
#
# Environment:
#   DATABASE_URL           required (or BACKUP_DATABASE_URL, which wins). Direct
#                          or session-pooler URL (port 5432); the transaction
#                          pooler (6543) cannot run pg_dump. Prisma-only query
#                          parameters (?schema=, &pgbouncer=) are stripped,
#                          since libpq rejects them.
#   BACKUP_ENCRYPTION_KEY  required. Long random passphrase. Keep a copy
#                          OUTSIDE the server: without it backups are useless.
#   RCLONE_REMOTE          required. rclone destination, e.g. "b2:recete-backups/db".
#   BACKUP_RETENTION_DAYS  optional, default 14.
#   BACKUP_LOCAL_DIR       optional, default /var/backups/recete.
#   BACKUP_HEALTHCHECK_URL optional. Pinged on success (and /fail on failure),
#                          e.g. a healthchecks.io check, so a stopped timer is noticed.
set -euo pipefail
umask 077

: "${BACKUP_DATABASE_URL:=${DATABASE_URL:-}}"
[ -n "$BACKUP_DATABASE_URL" ] || { echo "DATABASE_URL is not set" >&2; exit 1; }
# Drop the query string (Prisma's schema/pgbouncer/connection_limit) and ask
# for TLS through the environment instead.
DB_URL="${BACKUP_DATABASE_URL%%\?*}"
export PGSSLMODE="${PGSSLMODE:-require}"
: "${BACKUP_ENCRYPTION_KEY:?BACKUP_ENCRYPTION_KEY is not set}"
: "${RCLONE_REMOTE:?RCLONE_REMOTE is not set}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
LOCAL_DIR="${BACKUP_LOCAL_DIR:-/var/backups/recete}"

ping_hc() {
  [ -n "${BACKUP_HEALTHCHECK_URL:-}" ] || return 0
  curl -fsS -m 10 --retry 3 "${BACKUP_HEALTHCHECK_URL}$1" >/dev/null || true
}
trap 'ping_hc /fail' ERR

for bin in pg_dump gpg rclone; do
  command -v "$bin" >/dev/null || { echo "missing: $bin" >&2; exit 1; }
done

mkdir -p "$LOCAL_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FILE="recete-db-$STAMP.dump.gpg"
OUT="$LOCAL_DIR/$FILE"

echo "Dumping database -> $OUT"
# --no-owner/--no-privileges: restorable into a fresh project whose role names
# differ. Passphrase through fd 3, never on the command line (visible in ps).
pg_dump --dbname="$DB_URL" --format=custom --compress=9 --no-owner --no-privileges \
  | gpg --batch --yes --quiet --symmetric --cipher-algo AES256 \
        --pinentry-mode loopback --passphrase-fd 3 --output "$OUT" \
        3<<<"$BACKUP_ENCRYPTION_KEY"

SIZE=$(stat -c %s "$OUT" 2>/dev/null || stat -f %z "$OUT")
if [ "$SIZE" -lt 1024 ]; then
  echo "Backup is suspiciously small ($SIZE bytes); not uploading." >&2
  exit 1
fi
sha256sum "$OUT" | sed "s#  .*/#  #" > "$OUT.sha256"

echo "Uploading to $RCLONE_REMOTE ($SIZE bytes)"
rclone copy --no-traverse "$OUT" "$RCLONE_REMOTE/"
rclone copy --no-traverse "$OUT.sha256" "$RCLONE_REMOTE/"

echo "Pruning backups older than ${RETENTION_DAYS}d"
rclone delete --min-age "${RETENTION_DAYS}d" --include "recete-db-*" "$RCLONE_REMOTE/"
# Local copies are only a convenience for a fast restore; keep 2 days.
find "$LOCAL_DIR" -maxdepth 1 -name 'recete-db-*' -mtime +1 -delete

ping_hc ""
echo "Backup complete: $FILE"
