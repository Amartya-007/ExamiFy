---
name: examify-database-safety
description: Apply Examify migration, schema, RLS, performance, concurrency, backup or restore procedures for Supabase Postgres.
---

# Examify database safety

1. Use the official Supabase and PostgreSQL skills for mechanics. Inspect `supabase/migrations`, `supabase/baseline/examify_full_schema.sql`, `lib/db.ts`, `tests/catalog.ts` and `tests/migration-consistency.test.ts`. Establish roles, ownership and migration prefix.
2. Create a new timestamped migration for changes. Keep the fresh-install baseline in sync when final schema changes. Preserve applied files and rows. Specify the application compatibility window, data preconditions and a forward repair or restore plan.
3. Exercise fresh install and upgrade with representative legacy rows. Check grants, SECURITY DEFINER search paths and RLS for anonymous, owner, other user and service roles. Inspect plans on realistic synthetic cardinality. Use separate connections to prove contention.

Rehearse recovery with `docs/operations/BACKUP_AND_RESTORE.md` and `tests/restore.test.ts`. Verify concurrency with `scripts/check-postgres-concurrency.mjs` on disposable local PostgreSQL.

## Verification

Run `node --import tsx --test tests/database.test.ts tests/baseline.test.ts tests/migration-consistency.test.ts`. For concurrency run `node --import tsx scripts/check-postgres-concurrency.mjs` with disposable local Postgres binaries and the pg driver. Confirm the linked project ref matches the intended target before using the read-only `npm run db:migrations` and `npm run db:check-hosted`. A pending local suffix is expected before deployment. A hosted-only version, an unexpected gap or catalog mismatch needs investigation. The latter command compares selected catalog entries for applied versions. Check backfilled data invariants with separate read-only queries.

## Security and completion

Never apply the baseline to an existing database, disable RLS to pass a test, or mark a failed migration applied. A production mutation or restore needs explicit target approval and a verified recoverable backup. Keep dumps and customer records out of source control.

On drift or failed SQL, stop dependent deployment and compare schema, history and actual data before a forward repair. Done requires fresh and upgrade parity, isolation evidence, a recovery path and an explicit status for any hosted verification.
