# Test results

## Baseline and integrated run

| Check                                           | Baseline                                      | Integrated                                       |
| ----------------------------------------------- | --------------------------------------------- | ------------------------------------------------ |
| `npm test`                                      | Exit 1, 52 passed and 3 failed                | Exit 0, 90 passed and 0 failed                   |
| `npm run typecheck`                             | Exit 0                                        | Exit 0 after Next regenerated route validators   |
| `npm run lint`                                  | Exit 1, scratch settlement script was untyped | Exit 0                                           |
| `npm run build`                                 | Exit 0                                        | Exit 0, Next production build and type check     |
| Worker `tsc --noEmit` and `npm run agent:build` | Worker build exit 0                           | Both exit 0. Worker has no separate test script. |
| `npm audit --json --prefix .`                   | 0 advisories                                  | Exit 0, 610 lock entries and 0 advisories        |
| `npm audit --json --prefix agent`               | 0 advisories                                  | Exit 0, 280 lock entries and 0 advisories        |
| `git diff --check` and staged equivalent        | Worker example had an extra blank line        | Both exit 0                                      |

The original failures reproduced before modification. The production `npm run check` smoke test also exited 0 for anonymous request rejection, cross-origin mutation rejection, worker credential rejection, callback/reset and public pages.

1. `captured pack payments retain Razorpay invoice references separately` failed because no `apply_payment` call was made. The webhook acknowledged a successful pack as an invoice with no valid subscription association.
2. `merged baseline schema matches the result of all migrations` failed because the final security mode for `apply_payment` differed.
3. `existing subscribers are carried into the registry and keep their plan` failed with a missing `receipt_snapshot` column. The test selected the historical migrations by position and ran a newer migration out of order.

One intermediate build picked up an ignored development route validator left behind by moving the receipt page. It was subsequently refreshed. An intermediate TypeScript failure in an auth fixture was fixed before the passing build. The scratch settlement script now requires IDs as arguments, uses the typed response and reports only the outcome.

## Focused runs

| Command or test                                                       | Result                                                                                                                                                                                                                         |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `node --import tsx --test tests/webhook-security.test.ts`             | Exit 0, 5 passed                                                                                                                                                                                                               |
| `node --import tsx --test tests/admin-csv.test.ts`                    | Exit 0, 2 passed                                                                                                                                                                                                               |
| `tsx --test tests/billing-routes.test.ts tests/billing-rules.test.ts` | Exit 0, 33 passed at the billing workstream checkpoint                                                                                                                                                                         |
| `tsx --test tests/account-access.test.ts`                             | Exit 0, 10 passed at authentication verification                                                                                                                                                                               |
| `tsx --test tests/baseline.test.ts tests/billing.test.ts`             | Exit 0, 20 passed after the independent database corrections                                                                                                                                                                   |
| `npm install-scripts ls --json` and worker equivalent                 | Empty unreviewed-script list for both trees                                                                                                                                                                                    |
| `npm ci --no-audit` and `npm --prefix agent ci --no-audit`            | Both exit 0 in an isolated copy, 505 and 209 installed packages. Worker production build passed from the isolated copy. A fresh web install and production build passed in a second isolated copy using fixture configuration. |

The clean-install run surfaced deprecation notices for ESLint and two existing worker transitive dependencies. The native audit returned no known advisories. The policy allows the exact esbuild postinstall version. It denies no-op and diagnostic-only scripts from Speed Insights, Google Gen AI, LiveKit local inference, and protobufjs. The fsevents release includes its platform binary, and its rebuild script is denied.

## Database integrity

Applied 17 ordered migrations in a fresh PGlite fixture and compared its application catalog to the merged baseline. The historical subscriber upgrade runs separately. All 16 application tables had RLS enabled. The anonymous role had zero table-level SELECT grants. The catalog has 13 application policies. Only the service role can execute `apply_payment`. Authenticated sessions can use only the intended account-status predicate to evaluate restrictive RLS. The relevant definer functions have an explicit empty search path.

Ran `node_modules/.bin/tsx.cmd scripts/check-postgres-concurrency.mjs` against a fresh loopback PostgreSQL 17.12 cluster, with `pg` and the PostgreSQL distribution installed in a temporary verification directory. Exit 0. Two client connections and a third connection observing blocking verified six interleavings.

- Concurrent negative adjustments preserve the balance floor.
- Duplicate adjustments write one grant.
- Credit reservation and debit share an owner lock.
- Stale plan expiry preserves a concurrently synchronized replacement.
- A checkout in progress fences account deletion and a pending deletion fences new checkout.
- Concurrent capture processing grants the payment once.

Hosted Supabase and Razorpay were outside these checks. The provider-facing tests use synthetic IDs, a local database, and fake network responses. Database integration locally establishes schema and locking behavior. The hosted Auth role, payment delivery and provider timeout behavior still require staging validation.

## Browser and secrets

With fixture-only environment values, the application agent built production output and used Chrome 158.0.8127.37 through the repository's Playwright driver. Eleven public documents per mode passed in report-only and enforced CSP. The tested pages included sign-in and sign-up, password reset, pricing, legal pages and the expected 404. Every inspected framework and theme script carried the current nonce, the theme toggle and form validation hydrated, and the browser reported no policy violations or JavaScript errors. The local Speed Insights stub executed in both runs. A client-side Zod JIT probe caused auth-form violations on the first run and was disabled before rerunning. Hosted provider transitions remain outstanding.

Betterleaks 1.10.1 scanned the candidate tree and HEAD-reachable history with zero findings after path-and-rule-scoped fixture exceptions. The final working-tree scan read about 13.70 MB. The synthetic environment fixture was detected with scanner exit 73 and the wrapper returned zero after the expected detection. A separate synthetic credential in a temporary repo was detected in history after it was removed from the checked-out file. No measured exact match of selected runtime secrets appeared in the prior audit artifacts or browser static assets. The known historical Gemini blob was reachable from one Codex ref in the latest local ref check, with no match in the three branch, tag and remote-tracking refs inspected. Provider usage, credential revocation and the CI run on GitHub remain unverified.

The six focused billing route checks after independent review passed. The added tests cover a late pack capture after its owner is removed, delivery of a full refund before the original capture, repeated delivery, and resuming the next record of a time-limited provider response while still processing refunds and checkout recovery.
The job-level checkpoint regression also passed. It verifies that a previous stored window and offset survive the route-level reconciliation wrapper. Independent re-review confirmed a conflicting refunded amount receives HTTP 503 before changing financial records, a confirmed full refund remains receipt-only across capture replay, and a timed-out provider request aborts at the phase deadline without starting another attempt.
