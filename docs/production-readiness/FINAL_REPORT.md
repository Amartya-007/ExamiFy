# Examify release assessment · 14 December 2026

**READY FOR LOCAL DEVELOPMENT** · initial audit at 068fcfc, refreshed against 5dc25ce and the current uncommitted working tree. Production approval is withheld. No production changes, hosted migrations, real payment actions, live AI evaluations, deployment, push or paid provisioning were performed.

## Executive summary

The [initial audit](AUDIT.md) found working billing, ownership, RBAC and credit controls alongside a broken HTTP smoke assertion, transitive advisories, insufficient failure visibility, unfinished recovery evidence and no durable provider spend ceiling. Local changes add database-backed coordination, spending controls, TOTP, safer exports, operational signals, recovery procedures and regression coverage. The most consequential remaining gaps are hosted recovery, authentication and authorization behavior, real payment delivery and worker/provider integration.

Six P0 items remain partial. PR-027, 028 and 077 need deployed signed delivery and replay. PR-062 needs actual grants and staff assignments. PR-079 and 084 need provider-backed refund and deletion verification. A discrepancy between the installed schema, web and worker contracts can affect money or access. Do not admit paying customers until these checks pass and the release owner approves the target.

## Requirement coverage

The [tracker](TRACKER.md) preserves the original findings, approach, dependency, priority and current evidence individually. [Routing](SKILL_ROUTING.md) maps the same ordinals to skills and approvals. The skill setup report covers a separate earlier step. Each total below counts a requirement once.

| Current classification | Count |
| --- | ---: |
| Previously implemented, now verified locally | 5 |
| Newly implemented or improved and verified locally | 17 |
| Partially implemented | 53 |
| Implemented but unverified | 3 |
| Needs improvement | 2 |
| Not implemented | 0 |
| Requires owner action | 12 |
| Blocked by external infrastructure | 5 |
| Not applicable to current architecture | 5 |
| **Total** | **102** |

**75 applicable items remain unresolved** including 12 owner and 5 infrastructure gates. Of the 22 local closures, PR-008, 011, 012, 052 and 059 confirm prior behavior. The rest include newly tested controls and documentation where the requirement permits a procedure. PR-013, 023, 080, 100 and 101 are provisional engineering exclusions. Reopen if reversible user archives, parallel job infrastructure, mid-cycle product changes or a retrieval corpus become necessary. No owner acceptance is implied.

## Implementation by phase

Paths are relative to the repository root. All phases share the integrated checks below. Focused verification ran during parallel work. Full builds ran at integration points, not after every individual edit. No new runtime or development dependency was added. Six ordered migrations follow the initial audit. The last three are described in the follow-up section. Applied versions were preserved. Other phases have no separate migration.

| Phase and finding | Added | Updated | Evidence and limitation |
| --- | --- | --- | --- |
| 1 · Query volume, upgrade safety and recovery | lib/history.ts, scripts/check-feedback-plan.mjs, tests/restore.test.ts, database and recovery guides | attempts, interviews, users and billing GET routes, lib/billing/records.ts, shared baseline, scripts/check-postgres-concurrency.mjs | Two batched dashboard history reads at both 1 and 100 rows. Cursor ties and SQL rollback passed. Isolated restore passed. Hosted recovery and pool headroom unknown. |
| 2 · Duplicate claims and delayed work | 20261213010000_billing_delivery_leases.sql, tests/billing-reliability.test.ts, scripts/check-load.mjs | lib/db.ts, lib/billing/server.ts, reconcile-job.ts, reconcile.ts, webhook route, AppShell, CommandMenu and UsersTable | Token ownership, stale release, UTC clamp, GET backoff and timeout checks passed. Load sample below. Real cron and expired-worker recovery need staging. |
| 3 · Error visibility and availability | instrumentation.ts, lib/telemetry.ts, private health/ready route, app/global-error.tsx, app, focus and admin segment boundaries, tests/error-pages.test.ts and operations.test.ts, uptime workflow | lib/http.ts, root error, not-found and callback response | Scrubbed events, request IDs, liveness, probe denial and recovery markup passed. No connected alert destination or external status page. |
| 4 · Session assurance and input boundaries | 20261213063126_mfa_assurance.sql, app/auth/mfa, app/api/auth/mfa, lib/request-body.ts, tests/mfa-db.test.ts and security-ux.test.ts | proxy.ts, auth, settings, admin and voice handlers, lib/browser-security.ts, Supabase config, access and RBAC tests | Enrolled AAL1 denial, AAL2 owner access, suspension, admin checks, body bounds and CSP origin tested. Actual Auth settings and enforced CSP remain open. |
| 5 · Repeatability and delivery | quality workflow, Dependabot, PR template, tests/seed.ts, seed.test.ts, CHANGELOG.md, release guides | Both lockfiles, README.md, AGENTS.md, deployment checklist | Seed idempotency passed. Audits clean. No remote workflow execution, branch enforcement, DNS or email proof. |
| 6 · Financial conflicts | lib/billing/active-plans.ts and billing architecture guide | checkout, webhook and overview routes, settlement, refunds, reconciliation and billing tests | Exact counts avoid row truncation. Mismatched amounts and refunds remain reviewable. Replays and no-credit failures tested. Verify Test Mode and legal obligations. |
| 7 · Privacy, consent and access | settings/export route, components/marketing/PerformanceChoice.tsx, lib/public-pages.ts, robots, sitemap and scripts/check-public.mjs | layout, homepage, privacy page, Settings, lib/settings.ts and account-access tests | Cross-owner, cross-origin, MFA and suspended export denial tested. Chrome public checks passed. Authenticated accessibility audit and legal review pending. |
| 8 · Provider exposure and quality | 20261213020000_ai_spend.sql, lib/ai-policy.ts, local policy fixture, lib/ai-spend.ts, agent/src/voice-policy.ts, scripts/check-ai-contention.mjs, AI evaluation, spend and voice tests | lib/ai.ts, practice, voice-session, internal voice route, agent/src/main.ts, browser fixtures and credit tests | Competing budgets, bounded fallback, replay, malformed output, evidence and denial checks passed. Rates, voice reliability and semantic quality need real review. |
| 9 · Configuration | lib/operations.ts, architecture and environment inventories | Web and worker examples, production startup, payment and DB clients | Invalid options, URL restrictions, missing production AI policy and pilot targeting tested. Some service inputs are validated only on use. |
| 10 · Admin visibility | Operations, AiUsage, AiPause and app/api/admin/ai/route.ts | app/admin/page.tsx and overview counts | Permission-gated job, webhook, release and usage summaries. Pause requires an active authorized super admin and audit. Test final rendered dashboard with staged roles. |
| 11 · Integration | Browser, load, SQL and negative regression fixtures listed above | scripts/check-http.mjs, check-auth.mjs, check-hosted.mjs and verification scripts | Updated invitation redirect expectation, isolated receipt identity, fixed lint and independently rechecked money and provider failures. Hosted scripts were not executed against live accounts. |
| 12 · Handoff | [System architecture](../architecture/SYSTEM_ARCHITECTURE.md), [configuration](../architecture/CONFIGURATION.md), [security](../security/SECURITY.md), [threat model](../security/THREAT_MODEL.md), operations, AI, billing and testing guides | Tracker, skill references, README, agent guidance | Owners must attach target-specific evidence to the matching IDs before release. |

The migration files live under supabase/migrations and apply in timestamp order, including AI before MFA. The merged baseline is for fresh comparison. Existing working edits to legal, pricing, payment and staff screens remain in the checkout. The change count against Git HEAD includes earlier work. Review those files with the owner before publishing.

## Follow-up integration on 14 December

The checkout advanced to 5dc25ce and already included the voice-credit window, encryption implementation and a ninth Examify skill. The inventory now includes **18 enabled repository skills**. Codex CLI 0.171.0 returned the complete set on a forced app-server reload with no errors. All 18 passed the installed metadata validator. The routing check validates both 102-row lists, priorities, statuses, local references and command names.

- **Database and worker.** The committed 20261213090000_voice_credit_window.sql extends voice reservations to 35 minutes while leaving the text default at five. The existing working-tree 20261213100000_encrypted_sensitive_fields.sql expands protected storage. The new 20261214010000_encrypted_backfill_guard.sql and baseline add service-only paged reads and conditional replacements. The independent PostgreSQL run demonstrated that a competing edit survives a stale encrypted write. Operator checkpoints from before this version require a fresh pass.
- **Readiness and spend.** Updated instrumentation.ts, the protected readiness route, lib/voice-session.ts, lib/practice.ts and the private callback. Missing key configuration stops new voice and grading work before spend admission. Job ownership and mode are checked before decryption. Callbacks return only approved worker fields. Assigned and unassigned startup failures use different conditional cleanup.
- **Key lifecycle.** Added scripts/security/field-inventory.ts and maintenance-env.ts. Updated the verification, rotation, restore and backfill scripts. A 503-row fixture catches a historical key beyond the old 500-row sample. Full scans, file and shell target disagreement, stale writes, malformed data and sanitized failure logs are tested. See [cryptography](../security/CRYPTOGRAPHY.md) before working with any live records. The web-only keys, real key custody, hosted migration and recovery remain unverified.
- **Delivery.** The web manifest includes nested security tests. CI now includes template audit and an isolated encrypted restore. No real keys were initialized, activated or retired. No hosted backfill ran.

## Measurements and verification

| Measure | Baseline | Final local observation |
| --- | --- | --- |
| npm test | 114 passed in 47.7 s | 211 passed, zero failed or skipped in 59.8 s. No coverage instrumentation or percentage claim. |
| Typecheck, ESLint, web and worker builds | Passed | Passed. Next compile 5.1 s versus 8.1 s earlier. Cache and parallel load differ. Node emitted DEP0205 for module.register. |
| HTTP and browser | Smoke failed on expected callback status | Built app verified 307, invite destination, no-store, auth denials, cross-origin and public routes. Chrome 159.0.8154.58 tested canonical metadata, 375 and 1280 px home widths, keyboard consent, anonymous MFA and 404 recovery. Voice adapter loaded locally. |
| npm audit | Web critical cross-spawn and low minimatch, worker low minimatch | Zero known advisories reported in either tree. This does not establish absence of application security defects. |
| Schema and recovery | 20 ordered versions, no restore evidence | 26 versions and 612 catalog entries. Final synthetic PGlite image 4,903,630 bytes, ready in 1,281 ms, checks complete in 1,412 ms under parallel load. No hosted RTO claim. |
| SQL performance | No comparable hosted trace | PostgreSQL 17.12, 40k attempts. Median 3.621 ms current vs 2.990 ms trial. 4k-row insert 61.162 vs 46.801 ms. Timing varied. The trial generated 464,020 additional WAL bytes. Kept current index. [Experiment](../architecture/DATABASE_ARCHITECTURE.md). |
| Static JS files | 2,559,124 bytes | 2,609,319 bytes, up 50,195. Total build chunks, not per-page transfer. Measure initial route cost before further splitting. |
| Startup to local health | 1,210 ms | 1,858 ms. No hosted cold-start conclusion. |
| AI accounting | Customer holds only for this comparison | Model, estimated exposure, usage where available, outcome, pause and caps recorded. One of two competing 60-unit calls admitted under a synthetic 100-unit ceiling. Actual cost savings unavailable. |

### Anonymous loopback workload

Run `node scripts/check-load.mjs` after the production build. Four clients per path, 100 requests per path and zero unexpected responses in both samples. Driver RSS 75–93 MiB initially and 76–90 MiB in the first final run. Server CPU, memory, authenticated traffic and database capacity remain unmeasured.

| Route and response | Requests/s before → after | p50 ms | p95 ms | p99 ms |
| --- | ---: | ---: | ---: | ---: |
| /api/health 200 | 488 → 299 | 7.1 → 12.0 | 17.2 → 19.1 | 21.8 → 32.7 |
| /api/profile 401 | 439 → 263 | 7.8 → 13.0 | 9.9 → 17.1 | 39.4 → 66.0 |
| /api/interviews 401 | 504 → 289 | 6.7 → 10.9 | 11.0 → 21.8 | 26.8 → 45.9 |
| /sign-in 200 | 156 → 89 | 19.2 → 35.4 | 28.0 → 54.4 | 158.5 → 256.9 |

The table compares the original sample to the first run after integration. Two more complete runs recorded zero unexpected responses. Sign-in p95 across the three runs was 54.4, 51.1 and 58.6 ms. Each path had a higher p95 than at baseline. The runs span different sessions and revisions. Profile first render, middleware and host utilization on a controlled target before attributing the difference.

## Verification record and limits

Run the [local guide](../testing/TESTING.md). The final application run passed `npm run typecheck`, `npm run lint`, `npm test`, `npm run agent:build`, `npm run build`, `npm run check -- --browser` and the load script. Both npm audits ran against the updated lockfiles. PostgreSQL checks ran separately with the optional local driver and binaries. Ten contention groups passed. The final encrypted restore also verified a 4,888,206-byte image with synthetic historical and rotated keys and missing-key rejection. See [restore details](../operations/BACKUP_AND_RESTORE.md). Scope excludes remote operations, Docker image rollout and authenticated provider journeys.

The template audit and encrypted restore commands passed. The pinned Betterleaks 1.10.1 Windows archive matched the published SHA-256. The scanner rejected its synthetic example and found no candidate leaks in separate working-tree and Git history runs. Ignored local files and hosted secrets were outside the scan. All 45 environment template names appear in the inventory. Local links in 27 documents, workflow YAML syntax, original requirement labels and Git whitespace checks passed. A fresh app-server reload returned all 18 enabled repository skills with zero discovery errors.

Independent local review covered MFA, RLS, export ownership, origin controls, telemetry, checkout and readiness, then provider, worker, billing and refund boundaries. Review identified a conflicting capture marked processed, missing pack timeout, blocked CSP invite origin, unintended fallback on permanent errors and delayed release of a denied voice hold. Corrections were tested. A 74-test follow-up review also verified that a simulated stalled pack POST was sent once, mismatches left no processed timestamp, and losing a worker assignment race did not release another worker's credit. The subsequent PostgreSQL suite also observed blocking and both assignment commit and rollback paths. A further review caught an ambiguous maintenance target when shell and file credentials differed. The corrected guard rejects conflicting project and key sources before applying changes. Separate checks confirmed both sources trigger production safeguards. Human release sign-off, real provider confirmation and the full accessibility matrix remain pending.

## Infrastructure and cost

No newly provisioned service or recurring commitment. Incremental purchased infrastructure in this run was zero. Actual bills, plan limits, operating cost and savings are unavailable. Vercel compute and transfer, Supabase database, recovery and Auth, worker compute, LiveKit room time, OpenAI or Gemini usage, Razorpay fees, domain, email and CI minutes depend on the selected accounts and volume. Model monthly cost as measured usage by model and modality multiplied by approved rates plus platform, transaction and recovery charges. The [AI policy](../ai/AI_COST_MANAGEMENT.md) estimates vendor exposure separately from customer credits.

New storage grows with provider attempts and failed deliveries. Admission serializes on a shared gate and aggregates current-period usage. Benchmark at projected concurrency before expanding caps. Set retention and monitor storage without deleting unsettled records. Free quotas, backup availability, maximum request duration, build minutes, sender restrictions and worker concurrency must be checked against the chosen plans. Any increase in billing, capacity, paid backup tier, separate broker, hosted monitoring or provider load needs owner approval.

## Owner action and release sequence

1. **GitHub and staging.** Select the intended release SHA and worker image. Enable branch rules and CI, confirm the actual scan and verify jobs, and create isolated staging and preview settings in [deployment](../operations/DEPLOYMENT.md). Keep production keys outside previews.
2. **Supabase.** Verify web-only key custody, complete data and historical-key recovery, the exact project, recovery objectives, restorable backup, applied migration prefix and grants. Rehearse restoration in isolation. Approve the target before applying any pending SQL. Verify service and authenticated roles, two separate users, suspension, last-admin and enrolled MFA behavior.
3. **Auth and email.** Check Authentication → URL Configuration, Providers, MFA and SMTP. Verify real recovery, invitation, expired sessions, logout, lost-device recovery and sender authentication. Set mandatory staff MFA and enforced CSP only after staging proof.
4. **Billing.** Configure matching Test Mode plans, server and public identifiers, private credentials, signed delivery and reconciliation. Run the [billing matrix](../billing/BILLING_ARCHITECTURE.md) for payment failure, conflicting amounts, partial and full refunds, ordering, cancellation, account deletion and immutable receipts. Keep checkout paused until approved.
5. **AI and voice.** Approve models, privacy, prices, quotas and maximum spend. Supply AI_POLICY_JSON and independently configure the matching worker. Confirm provider access and prior key revocation. Run the [evaluation protocol](../ai/AI_EVALUATIONS.md) with synthetic inputs, verify dispatch, interruption and reconnect, then reconcile actual usage. No live quality score was measured.
6. **Product and legal.** Approve the catalog, website and support mailbox, consent and retention behavior, processor disclosures, export and deletion scope, and tax obligations. Complete authenticated mobile, contrast, zoom, keyboard and screen-reader checks. Confirm the five conditional exclusions.
7. **Operations.** Verify [alerts](../operations/MONITORING.md), public and protected probes, scheduled billing, log retention, status publisher and [incident process](../operations/INCIDENT_RESPONSE.md). Rehearse [rollback](../operations/ROLLBACK.md) and check the domain, TLS and email records before authorizing cutover. Record verified evidence per ID. Require a separate production decision.
