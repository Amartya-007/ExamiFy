# ExamiFy Codex evidence pack

Updated: 2026-12-14 (post-publication audit)

## Project

Fresh Next.js 16.4.6 and TypeScript project at the repository root. A read-only reference copy was used for behavior reference during early development. The UI is not integrated yet; integration waits for the selected PR #2 design commit. The attached requirements are in `docs/examify_backend_spec_prompt.md`.

## Implemented

- Supabase email/password auth, Google OAuth initiation, PKCE recovery callback, profile/preferences updates, password changes, and recent-auth account deletion with session revocation.
- Versioned migrations for profiles, shared question sets, private practice attempts and feedback, RLS, worker fencing/recovery, grading leases, AI quotas, account preferences, interview source, and private scratchpads.
- Dashboard, filtered/sorted interview list, interview builder, search, interview detail, retake, start/complete, feedback, PDF export, and settings APIs.
- OpenAI structured question generation and five-category scoring. Empty candidate transcripts do not receive scores, and concurrent grading retries preserve one report.
- LiveKit room credentials and TypeScript OpenAI Realtime agent, transcript captions/checkpoints/recovery, voice setup, interruption handling, mute/device controls, and scratchpad save support in the browser adapter.
- Same-origin validation for cookie-authenticated writes, Zod validation, private no-store responses, secret-safe logs, scoped service-role mutations, and security headers.
- The requested `nodejs-backend-patterns`, `supabase`, `nextjs-supabase-auth`, and `security-best-practices` skill instructions are present under `.agents/skills/`. The requested Ponytail skill was invoked with `npx skills use`, and its full output was read and followed for this coding task.

## Verification

| Check                                                   | Result                      | Evidence                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web TypeScript                                          | **PASS**                    | `npm run typecheck`                                                                                                                                                                                                                                                          |
| Unit and PGlite checks                                  | **PASS**                    | `npm test`: 15 tests cover migration isolation, RLS, worker fencing, retries, five-question validation, empty-call scoring, UI payload mapping, and streak calculation.                                                                                                      |
| Production web build                                    | **PASS**                    | `npm run build`                                                                                                                                                                                                                                                              |
| LiveKit worker build                                    | **PASS**                    | `npm run agent:build`                                                                                                                                                                                                                                                        |
| Production dependency audit                             | **PASS**                    | `npm audit --omit=dev`: zero vulnerabilities.                                                                                                                                                                                                                                |
| HTTP smoke                                              | **PASS**                    | `npm run check`: root, protected reads, cross-origin writes, worker credential, auth callback, and reset page.                                                                                                                                                               |
| Local Auth/settings API integration                     | **PASS**                    | With the local Docker Supabase values in ignored `.env`, created and deleted a temporary account and verified `/api/auth/me`, preferences update, and current-session lookup. No account was left behind.                                                                    |
| Voice adapter fixture                                   | **PASS**                    | `npm run check:voice -- --load-only`: browser fixture loads and adapter bundles; no provider calls made.                                                                                                                                                                     |
| Local Supabase migrations                               | **PASS**                    | Docker-backed local stack applied all three migrations. `supabase migration list` showed all three present in local history.                                                                                                                                                 |
| Local database advisors                                 | **PASS with info findings** | `supabase db advisors --level warn` returned no warnings. Info-level run noted unused indexes on an empty local DB and RLS enabled without a policy on private `usage_windows`; that table is in the unexposed `private` schema and is explicitly revoked from client roles. |
| Real OpenAI/LiveKit voice session                       | **PENDING**                 | Requires configured provider credentials, a confirmed test account, and microphone permission.                                                                                                                                                                               |
| Two-user live report privacy check                      | **PENDING**                 | PGlite policy tests pass; no two-account live Auth session was provisioned.                                                                                                                                                                                                  |
| UI integration and desktop/mobile light/dark comparison | **PENDING**                 | Waiting for the selected design commit from PR #2.                                                                                                                                                                                                                           |
| Managed Codex Security scan                             | **PENDING**                 | The Codex Security tool was not exposed in this session. The local security-best-practices skill was used for review.                                                                                                                                                        |
| Context7 package-doc lookup                             | **PENDING**                 | Context7 tools were not exposed in this session. Package versions are pinned in the lockfiles; the installed Next.js route-handler guide was read locally.                                                                                                                   |

## Transport and account-session notes

- The requirements document describes custom WebSocket endpoints. The implemented voice path uses LiveKit WebRTC rooms and short-lived LiveKit tokens instead; `/api/voice-setup/sessions` returns `sessionId`, `url`, `token`, and `transport: "livekit"`. The browser UI must connect through LiveKit.
- Supabase Auth does not expose a supported per-device session-list API through the installed server client. `/api/settings/sessions` reports the current browser session and states this limitation rather than inventing other sessions.
- No hosted Supabase project was linked or modified. These migration results and `.env` keys apply to the local Docker-backed database only. OpenAI and LiveKit keys remain unconfigured because no credential source was connected.

## Setup status

Environment templates contain placeholders. Do not put keys in this file. No private interview transcript or provider secret is included. The current root page remains a backend placeholder until the UI is ready.

## Final billing deployment-preparation addendum — 2026-11-28

This dated status supersedes earlier point-in-time statements above about hosted Supabase, UI readiness, and environment setup. Earlier entries are retained as historical notes.

### Local billing implementation and validation

- Billing Phases 1–4 are present in this local workspace: immutable receipt snapshots, separate Razorpay invoice metadata, receipt/PDF rendering, settlement and refund handling, admin reporting, reconciliation, and retention behavior.
- `npm test -- --test-reporter=tap`: **55 passed, 0 failed**. This suite uses PGlite and mocked Razorpay/PostgREST; it is not an end-to-end payment run.
- The Phase 4 validation record also reports passing TypeScript, ESLint, formatting, production build, dependency audit, HTTP smoke, baseline schema consistency, and hosted read-only schema comparison. Those checks were not rerun during this addendum.
- Read-only hosted comparison: target is the healthy ExamiFy production project; 10 migrations are applied and these three remain pending, in order:
  1. `20261129100000_billing_receipt_snapshots.sql`
  2. `20261129110000_billing_receipt_retention.sql`
  3. `20261129120000_billing_admin_management.sql`
- Hosted migration history matches local files, and the current hosted schema matches the applied migration files.
- Aggregate preflight checks found no duplicate or missing successful-payment receipt numbers, orphaned payment/refund references, or captured records missing their expected order/subscription reference. The new receipt snapshot and separate invoice URL columns are not yet present in production. No existing Razorpay invoice ID or legacy invoice URL was stored to backfill.
- No production migration, live charge, live subscription, or live refund was performed. A suitable hosted backup was not visible through the available read-only tools and still needs owner confirmation in Supabase Dashboard > Database > Backups.

### Razorpay test-mode status

- The local Razorpay key IDs are test-mode keys; no credential values are recorded here.
- A read-only Test Mode plans request returned HTTP 200 with zero plans.
- The local environment is missing `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_PLAN_PRO_MONTH`, `RAZORPAY_PLAN_PRO_YEAR`, and `CRON_SECRET`. `APP_URL` points to localhost; no verified production/preview URL is configured locally.
- Therefore, no real checkout, signed provider webhook, subscription purchase/renewal/cancellation, provider refund, or provider-backed reconciliation was verified. Automated tests cover mocked settlement, duplicate webhooks, refunds, receipts, authorization, and reporting.

### Repository and evidence provenance

- The public `main` branch does not contain this local billing implementation, its migrations/tests, `AGENTS.md`, `.env.example`, this evidence pack, or the billing deployment guide.
- The local checkout has no Git remote configured and contains a broad set of uncommitted and untracked changes. It has not been published.
- A targeted local source scan found no high-confidence credential literals; the ignored `.env` file was excluded and its values were not printed. Two untracked audio fixtures named for speakers remain in `docs/`; confirm their provenance and consent or exclude them before publishing. This is not a full secret scan of the public repository's entire history.
- Model provenance: this addendum was prepared with GPT-6. The repository does not record model/agent attribution for earlier phases, so no earlier model usage is claimed.

## Security remediation and release evidence

The security remediation covers payment classification, subscription-aware account deletion, transactional credit adjustments, stale plan protection, suspended-session authorization, webhook limits, browser headers, CSV exports, dependency install policy and privacy disclosures.

- [Implementation report](docs/security-remediation/implementation-report.md) and [task tracker](docs/security-remediation/task-tracker.md).
- [Test evidence](docs/security-remediation/test-results.md), including local builds, isolated database catalog comparison and multi-connection PostgreSQL checks.
- [Native agent execution log](docs/security-remediation/agent-execution-log.md), including review status and integration decisions.
- [Owner actions](docs/security-remediation/manual-actions.md) and [deployment checklist](docs/security-remediation/deployment-checklist.md).

The review used the security-and-hardening, parallel-agents and ponytail skills, the installed Next.js guides, Betterleaks, npm, PGlite and a loopback PostgreSQL fixture. All production changes still require owner approval. This evidence records local implementation, testing and deployment preparation.

## Post-publication engineering audit addendum — 2026-12-14

**Audit base SHA:** `d0bd018069fd8be0c439ffc6f009dd0bfe90b77c` (main, published to GitHub)
**Branch:** `post-pub-audit-20250725`

This addendum supersedes point-in-time test counts and pending items from earlier sections.

### Features committed since pre-release audit

| Feature | Commit | Status |
|---|---|---|
| AI spend tracking and policy enforcement | `0a9f027` | Committed and published |
| MFA enrollment and AAL2 enforcement | `e285188` | Committed and published |
| Application-level AES-256-GCM field encryption | `d344eb9` | Committed and published |
| Billing delivery leases and idempotency | `7628581` | Committed and published |
| Health check and readiness endpoint | `38e1240` | Committed and published |
| Data export and account management | `a46bfe9` | Committed and published |
| Operations dashboard and admin tooling | `a330da6` | Committed and published |
| Error boundary pages for all app layouts | `2fbc9be` | Committed and published |
| Voice credit window fix (503→409 regression) | `6ad3626`+`5dc25ce` | Committed and published |
| lucide-react upgrade 0.482.0 → 1.90.0 | Dependabot PR #8 merged | Committed and published |

### Current verification results (branch post-pub-audit-20250725)

| Check | Command | Exit Code | Result |
|---|---|---|---|
| Install dependencies (web) | `npm ci` | 0 | PASS |
| Install dependencies (agent) | `npm --prefix agent ci` | 0 | PASS |
| TypeScript (web) | `npm run typecheck` | 0 | PASS |
| Lint | `npm run lint` | 0 | PASS |
| Tests | `npm test` | 0 | PASS — **211 tests**, 0 failures, 0 skipped |
| Agent build | `npm run agent:build` | 0 | PASS |
| Production web build | `npm run build` | 0 | PASS — 29+ routes compiled |
| Secrets audit | `npm run secrets:audit` | 0 | PASS — 23 inventory items, 0 errors |
| Crypto restore check | `npm run crypto:restore-check` | 0 | PASS — isolated PGlite restore, historical key check, missing-key fail-closed, rotation v2 |
| npm audit (web) | `npm audit` | 0 | PASS — 0 vulnerabilities |
| npm audit (agent) | `npm --prefix agent audit` | 0 | PASS — 0 vulnerabilities |

### CI fix applied in this audit

Three test files (`tests/ai-evaluations.test.ts`, `tests/voice-admission.test.ts`, `tests/voice-callback.test.ts`) imported the gitignored `lib/ai-policy.local.json`, causing CI failures on a clean checkout. A committed fixture `tests/fixtures/ai-policy.fixture.json` with deterministic synthetic values now replaces that dependency. All 211 tests pass from a clean checkout without any local override file.

### Remaining pending evidence (unchanged from pre-release audit)

- Real OpenAI/LiveKit voice session: requires configured provider credentials and an authorized test room.
- Two-user live report privacy check: requires two live Supabase Auth accounts.
- Managed Codex Security scan: not available in this session.
