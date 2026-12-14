# Verification guide

Run from the repository root with the pinned npm version and both lockfiles installed. Use a clean environment without real provider credentials. The framework loads local environment files when present. Use isolated origins and publishable placeholders as in [CI](../../.github/workflows/quality.yml). Never point fixtures at a production project.

```sh
npm ci
npm --prefix agent ci
npm audit
npm --prefix agent audit
node docs/production-readiness/verify-routing.mjs
npm run secrets:audit
npm run crypto:restore-check
npm run typecheck
npm run lint
npm test
npm run agent:build
npm run build
npm run check -- --browser
node scripts/check-load.mjs
git diff --check
```

The Chrome option requires an installed browser supported by playwright-core. CI uses the non-browser HTTP check. A verified Betterleaks executable enables `node scripts/scan-secrets.mjs --self-test` and `node scripts/scan-secrets.mjs`. Source and Git history have different scope. Check the pinned workflow before scanning history.

| Concern | Reproduction and scope |
| --- | --- |
| SQL | tests/baseline.test.ts, migration-consistency.test.ts, restore.test.ts, seed.test.ts and database.test.ts run isolated PGlite. See [restore](../operations/BACKUP_AND_RESTORE.md). |
| Locks and query plans | With isolated PostgreSQL binaries and pg available run `node --import tsx scripts/check-postgres-concurrency.mjs`. Uses temporary local storage and separate clients. Do not substitute mocked timing. See [database results](../architecture/DATABASE_ARCHITECTURE.md). |
| Billing | Billing route, SQL and webhook tests cover signed synthetic events, replay, refused charges, payment conflicts, refunds, deletion and retries. Compare order, captured amount, credits, immutable receipt and grant count after each Test Mode case. |
| Account and admin | Account-access, error-pages, MFA, RBAC, admin and security-UX tests use synthetic principals. Verify cookie refresh, factors, role changes, denial paths, export and logout with separate accounts on staging. |
| AI | Run the [evaluation protocol](../ai/AI_EVALUATIONS.md). Check admission, fallback, timeouts and attempt replay against both provider and customer ledgers. tests/voice-admission.test.ts covers release after denial and protection of another worker's hold. |
| Operations | tests/operations.test.ts checks redaction, time budgets, provider read backoff, private readiness, switches, CSP origin and exact subscription counts. |
| Browser and load | check-http starts a loopback production server. check-public exercises home, keyboard consent, widths, anonymous MFA and 404 navigation. Voice load-only validates adapter bundling. check-load uses four clients and 100 requests per anonymous path. Report driver memory separately from server memory. |

## Staging acceptance

Use an authorized isolated project and synthetic accounts. Inspect scripts/check-auth.mjs and scripts/check-hosted.mjs before use because these can create users or records. Confirm a real invitation and recovery, revoked sessions, wrong tenant, last admin protection, checkout pause and billing event delivery. Compare two users' private responses and navigation history after logout. Rehearse an interrupted reconciliation and a failed upgrade in disposable storage.

With a named budget, run `npm run check:voice` against a local web process wired to staging. Verify dispatch, disconnect, reconnect, no-speech release, completed transcript, one settlement, feedback and cost reconciliation. Exercise keyboard-only navigation, visible focus and return, zoom, reduced motion, contrast, permission errors and screen-reader announcements across authenticated mobile and desktop flows. Include a denied microphone. Measure authenticated p95, error rate, browser asset transfer, database saturation and worker delay at increasing loads with stop conditions agreed in advance.

Record environment, command, actual result, revision, reviewer and limitations in the [tracker](../production-readiness/TRACKER.md). Stop affected rollout on a failure and preserve the first reproducible case. A passing fixture cannot establish provider behavior.
