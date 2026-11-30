# Supabase correction plan

Approved approach: retain the server/API Supabase architecture and SSR cookies.

- Replace Firebase compatibility APIs with explicit browser helpers and remove duplicate server auth actions.
- Persist scratchpad and account preferences through authenticated endpoints, showing write failures.
- Remove obsolete Vapi configuration, unsafe demo auth bypasses and verified unused code.
- Add idempotent profile/preferences initialization and backfill missing records with an additive migration.
- Exercise isolated hosted accounts, interview completion, feedback, credits, ownership and failure handling.
- Run tests, typecheck, lint, builds, dependency audit and security scan; document evidence and external setup.

Existing user changes, hosted records, service-only functions and RLS remain preserved. No payment integration.
