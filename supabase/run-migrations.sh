#!/bin/bash
# Applies pending Supabase migrations, in filename order, against DATABASE_URL.
# Each file runs at most once: applied files are recorded in public._migrations.
#
# public._migrations must already exist. On a database migrated before this
# table existed (production), create it with the one-time baseline first,
# otherwise this script would re-run 000_complete_setup.sql and everything
# after it:
#   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/db/baseline-migrations.sql
# For a brand-new empty database, pass --init to create the table and apply
# everything from 000.
#
# Usage:
#   DATABASE_URL="postgres://..." ./supabase/run-migrations.sh          # apply pending
#   DATABASE_URL="postgres://..." ./supabase/run-migrations.sh --init   # empty DB only
# See what is pending without applying anything: scripts/db/pending-migrations.sh

set -euo pipefail

if [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR: DATABASE_URL is not set."
  exit 1
fi

INIT=0
if [ "${1:-}" = "--init" ]; then INIT=1; fi

MIGRATIONS_DIR="$(cd "$(dirname "$0")/migrations" && pwd)"

has_table=$(psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -tAc "SELECT to_regclass('public._migrations') IS NOT NULL;")

if [ "$has_table" != "t" ]; then
  if [ "$INIT" -ne 1 ]; then
    echo "ERROR: public._migrations does not exist in this database."
    echo "  If the schema is already live (production): confirm the migrations in"
    echo "  scripts/db/baseline-migrations.sql are applied, then run it once:"
    echo "    psql \"\$DATABASE_URL\" -v ON_ERROR_STOP=1 -f scripts/db/baseline-migrations.sql"
    echo "  If this is a brand-new empty database: re-run with --init."
    exit 1
  fi
  tables=$(psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public';")
  if [ "$tables" != "0" ]; then
    echo "ERROR: --init refused: the public schema already has $tables tables."
    echo "  Baseline instead: scripts/db/baseline-migrations.sql"
    exit 1
  fi
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "CREATE TABLE public._migrations (filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());"
fi

echo "Checking for pending migrations..."

APPLIED=0
SKIPPED=0

for file in "$MIGRATIONS_DIR"/*.sql; do
  filename=$(basename "$file")

  already=$(psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -tAc "SELECT 1 FROM public._migrations WHERE filename = '$filename' LIMIT 1;")

  if [ "$already" = "1" ]; then
    SKIPPED=$((SKIPPED + 1))
    continue
  fi

  echo "Applying: $filename"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$file"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "INSERT INTO public._migrations (filename) VALUES ('$filename');"
  APPLIED=$((APPLIED + 1))
done

echo "Migrations complete. Applied: $APPLIED, Skipped (already applied): $SKIPPED"
