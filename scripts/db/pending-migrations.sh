#!/bin/bash
# Lists repo migrations (supabase/migrations/*.sql) not recorded in
# public._migrations. Read-only: runs only SELECTs, applies nothing.
#
# Usage:
#   DATABASE_URL="postgres://..." scripts/db/pending-migrations.sh
# Exit status: 0 = nothing pending, 3 = some pending, 1 = error
# (including a database with no public._migrations: baseline it first with
# scripts/db/baseline-migrations.sql).

set -euo pipefail

if [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR: DATABASE_URL is not set." >&2
  exit 1
fi

MIGRATIONS_DIR="$(cd "$(dirname "$0")/../../supabase/migrations" && pwd)"

# Read-only session: even a mistake here cannot write.
export PGOPTIONS="${PGOPTIONS:-} -c default_transaction_read_only=on"

has_table=$(psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -tAc "SELECT to_regclass('public._migrations') IS NOT NULL;")
if [ "$has_table" != "t" ]; then
  echo "ERROR: public._migrations does not exist. Run scripts/db/baseline-migrations.sql once first." >&2
  exit 1
fi

applied=$(psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -tAc "SELECT filename FROM public._migrations ORDER BY filename;")

pending=0
for file in "$MIGRATIONS_DIR"/*.sql; do
  filename=$(basename "$file")
  if ! grep -qxF "$filename" <<<"$applied"; then
    echo "$filename"
    pending=$((pending + 1))
  fi
done

if [ "$pending" -eq 0 ]; then
  echo "No pending migrations." >&2
  exit 0
fi
echo "$pending pending migration(s). Apply with: supabase/run-migrations.sh" >&2
exit 3
