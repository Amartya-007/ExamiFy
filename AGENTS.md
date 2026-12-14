<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Code discovery

Prefer the codebase-memory-mcp graph. Index the checkout first if necessary. Start with `search_graph`, follow callers or callees with `trace_path`, and inspect the implementation with `get_code_snippet`. Use `query_graph` for cross-cutting questions and `get_architecture` for an overview. Use targeted text or file searches for literals, configuration, non-code documents, unavailable tools or insufficient graph results.

## Engineering skills

For readiness work, find the numbered item in [skill routing](docs/production-readiness/SKILL_ROUTING.md). Load one primary skill and only the supporting skills needed for the current change. The [configuration report](docs/production-readiness/SKILL_CONFIGURATION.md) records scope, provenance and duplicate resolution.

| Task                                                                        | Primary workflow                                                                                                                                                                     |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Readiness evidence, architecture decisions, CI/CD, Git, release or rollback | `examify-production-readiness`                                                                                                                                                       |
| Razorpay checkout, webhooks, subscription state, refunds or receipts        | `examify-billing-integrity`                                                                                                                                                          |
| Text or voice generation, grounding, fallback or evaluations                | `examify-ai-engineering`                                                                                                                                                             |
| Provider spend, context limits, quotas or credit lifecycle                  | `examify-ai-cost-management`                                                                                                                                                         |
| Supabase database operations                                                | `supabase` for platform mechanics, `supabase:supabase-postgres-best-practices` for query/schema design and `examify-database-safety` for the Examify migration or recovery procedure |
| Authentication, authorization, tenant isolation and security review         | `examify-security-rbac`                                                                                                                                                              |
| Application-level encryption, keyrings, AAD and secret lifecycle            | `examify-cryptography`                                                                                                                                                               |
| Web, worker, provider, domain and environment configuration                 | `examify-configuration`                                                                                                                                                              |
| Behavioral regression, browser accessibility and independent evidence       | `examify-regression-testing`                                                                                                                                                         |
| React or Next.js rendering performance                                      | `vercel-react-best-practices`                                                                                                                                                        |
| Structured logs, metrics and alerts                                         | `observability-and-instrumentation`                                                                                                                                                  |
| Version-sensitive SDK or platform decisions                                 | `source-driven-development`                                                                                                                                                          |

Use the official Supabase skill already in this repository ahead of its plugin duplicate. Prefer the installed Next.js guides to canary examples. Use the LiveKit documentation and testing skills for worker-specific APIs; `gh-fix-ci` for an actual failing GitHub check; `find-skills` for a demonstrated gap. Superpowers supplies red/green testing and verification techniques. For security-sensitive work, threat-model the boundary up front and require independent security verification of the actual diff and its denial cases. Use the Codex Security skills according to their stated assessment phase. A second human reviewer can verify when the host lacks the review plugin.

Project invariants, security boundaries, explicit user scope and verified version-specific documentation govern application of examples in skills. A skill grants no permission to deploy, spend, publish, access production data or add integrations. When authorities disagree on intended behavior, identify the affected decision and seek the owner's direction. If a supporting plugin is unavailable, use the repository procedure and official versioned documentation. Record any verification capability still missing.

## Architecture and invariants

- The Next.js App Router serves UI and HTTP routes in `app/`. Shared domain logic lives in `lib/`. Supabase Auth supplies identity and Postgres enforces ownership, RPC grants, RLS and billing consistency. Enforce current account status, actor permission and target checks on the server. Protect the last active admin. Keep secrets out of client bundles, model inputs, logs, audit records and evidence.
- The web app and the TypeScript LiveKit worker in `agent/` deploy independently. Validate both sides of the private callback. Use the selected provider's documented contract and bounded synthetic data when testing text or realtime behavior.
- Preserve applied migration files. Add timestamped migrations, update the baseline for fresh installs, and verify both upgrade paths and grants. Check the linked target, applied prefix, data preconditions and recoverable backup before an explicitly authorized production mutation. Stop on unexplained drift.
- Verify Razorpay signatures and provider-side amount, currency, ownership and capture before settlement. Preserve atomic payment, ledger and immutable receipt facts. Replays grant once. Cancellation follows provider state; cancellation by itself neither refunds a payment nor removes credits.
- Admit billable AI work using the server-side reservation and usage checks. Preserve settlement idempotency, release failed holds and bound retries, fallback and context. Distinguish provider spend from customer credit balances. Agree on budget and synthetic inputs before paid evaluation or load.

## Database deployment workflow

### Commands

| Command | Purpose |
|---------|---------|
| `npm run db:preflight` | Identify pending migrations and check for missing dependency tables before pushing |
| `npm run db:push` | Run preflight then push (use this — never raw `supabase db push --remote` directly) |
| `npm run db:push:dry` | Dry-run to preview what would be applied without executing |
| `npm run db:list` | List remote migration history |
| `npm run db:diff` | Show schema diff between local and remote |
| `npm run db:verify` | Post-deployment: confirm all critical objects exist |

### Rules

1. **Always run `npm run db:preflight` before any migration push.** The preflight script verifies the linked project is a hosted instance (not local), identifies pending migrations, and checks for missing dependency tables.

2. **Use `npm run db:push` instead of raw `supabase db push --remote`.** The `db:push` script runs preflight first and aborts if dependency issues are found.

3. **Use `supabase migration repair --status applied <version> --remote` to record already-applied migrations.** Never INSERT directly into `supabase_migrations.schema_migrations`. The CLI repair command is the only supported method.
   ```
   node_modules/.bin/supabase migration repair --remote --status applied <version>
   ```

4. **`npm run db:push:dry` is advisory only — it bypasses preflight.** Use it to preview what `db push` would apply, but never treat a clean dry-run as a substitute for running `db:preflight` first. Always run `npm run db:preflight` before any actual push.

5. **Run `npm run db:verify` after any migration push** to confirm critical functions, tables, columns and constraints are present.

5. **Never apply DDL via the Supabase dashboard without immediately running `supabase migration repair`** to record it. Dashboard-applied DDL that is not recorded in `schema_migrations` will be replayed on the next `db push`, causing errors.

6. **Always commit migration files to git before pushing to production.** An uncommitted migration file cannot be recovered if the workspace is reset.

7. **Never use destructive rollback strategies.** Write forward migrations to fix problems. Never use `supabase db reset --remote`.

### How history drift occurred

The production database had DDL applied outside the normal migration workflow (directly via the Supabase dashboard or via `supabase db push` before the files were recorded). This left migrations whose effects were present in production but whose versions were absent from `supabase_migrations.schema_migrations`. The `db:push` command would then attempt to replay them, failing because the objects already existed.

The preflight script prevents recurrence by:
- Detecting when local files are not recorded remotely (pending migrations)
- Checking that tables referenced by pending migration functions exist in production before pushing
- Refusing to run against a local instance accidentally

## Verification and tracking

For behavioral changes, reproduce the observable case, see the correct-behavior test fail, then verify the fix at the normal entry point. Use `npm test` for the local suite; run lint, typecheck and web/worker builds as relevant. Use real concurrent database connections for locking claims. Use isolated accounts and provider test mode for hosted evidence. Keep public claims and observability events free of private records.

Track each implemented requirement by the routing ID with revision, owner, affected entry point, acceptance condition, redacted evidence, reviewer and remaining external action. Reuse the existing security tracker for matching findings and link its ID. Distinguish verified local, verified staging/hosted, pending, and owner-accepted inapplicability. Attribute each result to the environment actually observed. Record deployment and rollback revisions, schema compatibility and approval before a production release.

Use [TRACKER.md](docs/production-readiness/TRACKER.md) for the current requirement names and evidence. Preserve initial findings and update current status, environment and remaining gate after each change. The [test guide](docs/testing/TESTING.md) separates local Chrome, PGlite, real PostgreSQL and external tests. Run `node docs/production-readiness/verify-routing.mjs` for skill changes. Check the [release assessment](docs/production-readiness/FINAL_REPORT.md) against the actual revision before relying on any prior result.
