# Running database migrations

Migrations live in `supabase/migrations/NNN_*.sql` and are applied in filename
order. Applied files are recorded in `public._migrations`; nothing applies
them automatically (not the GitHub deploy, not `deploy.sh`).

`DATABASE_URL` is the Supabase Postgres connection string (Dashboard ->
Settings -> Database). Characters such as `?`, `@`, `#`, `%` in the password
must be URL-encoded. Never commit it.

## One-time: baseline an existing database

Production was migrated by hand and had no `public._migrations`. Before the
tooling below can be used there, record what is already live:

1. Confirm migrations `000`..`055` are live (spot-check the objects the newest
   ones create).
2. Run once:
   ```bash
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/db/baseline-migrations.sql
   ```

`supabase/run-migrations.sh` refuses to run against a database without
`public._migrations`, so it can never re-run `000_complete_setup.sql` on
production by accident.

## Every time a migration is added

```bash
# What is pending (read-only; exit 3 when something is pending)
DATABASE_URL="postgres://..." scripts/db/pending-migrations.sh

# Apply the pending files in order and record them
DATABASE_URL="postgres://..." supabase/run-migrations.sh
```

Apply migrations before deploying code that depends on them.

## Brand-new empty database

```bash
DATABASE_URL="postgres://..." supabase/run-migrations.sh --init
```

`--init` creates `public._migrations` and applies everything from `000`. It
refuses if the `public` schema already has tables.
