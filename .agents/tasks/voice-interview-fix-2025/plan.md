# Implementation Plan — Voice Interview Fix

## Root Cause Summary

**HTTP 503:** `reserve_ai_credit` creates the voice `ai_credit_usage` row with `expires_at = NOW() + INTERVAL '5 minutes'`. `admit_ai_provider` requires the credit to be active (not expired) when the agent calls back with `action:"open"`. If LiveKit job dispatch, worker startup, or agent compilation takes more than 5 minutes, the credit expires and `admit_ai_provider` returns `{"status":"invalid"}` → `throw unavailable()` → HTTP 503. Confirmed by tracing `lib/voice-session.ts` → `lib/credits.ts` → `supabase/migrations/20261213020000_ai_spend.sql` `admit_ai_provider`.

**HTTP 409:** The 503 error handler in `app/api/internal/voice/[id]/route.ts` correctly closes the attempt (`ended_at = NOW()`) when `worker_id IS NULL`. The LiveKit auto-retry of the same job then loads the closed attempt and hits `if (session.ended_at) throw new HttpError(409, "Session finished.")`. The 409 is semantically correct; the problem is the upstream 503.

---

- [ ] 1. **Extend voice credit reservation window via new DB migration.**
      Add an optional `p_expires_in interval` parameter (DEFAULT `'5 minutes'`) to `public.reserve_ai_credit`. The INSERT now uses `v_now + p_expires_in` instead of the hardcoded literal. Because it's a DEFAULT, all existing 4-argument call sites continue to work without modification. Voice sessions will pass `'35 minutes'` (matching the 30-min `open_credited_voice_job` window + 5-min buffer).
      Files: `supabase/migrations/20261213090000_voice_credit_window.sql` (new)
      Verify: `npm test` — `tests/credits.test.ts` and `tests/voice-admission.test.ts` pass. The `migratedDb()` helper in `tests/billing-test-db.ts` runs all migrations in sorted order, so the new migration is included automatically.

- [ ] 2. **Pass the extended expiry for voice reservations in lib/credits.ts.**
      In `reserveCredit()`, when `operation === "voice"`, add `p_expires_in: "35 minutes"` to the `.rpc("reserve_ai_credit", {...})` call. All other operations omit `p_expires_in` and use the DB DEFAULT of 5 minutes.
      Files: `lib/credits.ts`
      Verify: `npm run typecheck` passes. `npm test` passes (the mock-based `tests/voice-admission.test.ts` does not call `reserve_ai_credit` directly so is unaffected; `tests/credits.test.ts` exercises the PGlite migration path and validates the new default still works for non-voice operations).

- [ ] 3. **Add structured error logging to the internal voice route's open-action error handler.**
      After the cleanup attempt and before rethrowing in `app/api/internal/voice/[id]/route.ts`, add `console.error(JSON.stringify({timestamp, severity:"error", service:"web", module:"internal", event:"voice.open.failed", attemptId: session.id, action:"open", errorCategory, retryable:false}))`. Derive `errorCategory` from the error type: `HttpError` with status 503 → `"ai_unavailable"`, `HttpError` with status 409 → `"conflict"`, generic → `"unknown"`. Never include `AGENT_CALLBACK_SECRET`, API keys, `owner_id`, or token values.
      Files: `app/api/internal/voice/[id]/route.ts`
      Verify: `npm run typecheck` passes. Inspect that no secret environment variable names appear as values in the log statement.

- [ ] 4. **Add regression tests for the 503→409 failure sequence.**
      Create `tests/voice-callback.test.ts` using the same mock-fetch pattern as `tests/voice-admission.test.ts`. Include four test cases:
      (a) **Valid open** — `admit_ai_provider` returns `{status:"ok", job:{...}}`, `open_credited_voice_job` returns a row; expect HTTP 200 with session data.
      (b) **Expired credit (503 path)** — `admit_ai_provider` returns `{status:"invalid"}`; expect HTTP 503; assert the PATCH to `attempts` fires with `ended_at` set and query params `id=eq.X&owner_id=eq.Y&worker_id=is.null&ended_at=is.null`; assert `settle_ai_credit` fires with `{p_id: id, p_consume: false}`.
      (c) **Second callback after cleanup (409 path)** — GET `attempts` returns row with `ended_at` already set; expect HTTP 409.
      (d) **Already-assigned worker skips cleanup** — GET `attempts` returns row with a different `worker_id` set; `admit_ai_provider` returns `{status:"invalid"}`; expect HTTP 503; assert PATCH to `attempts` does NOT fire (cleanup is skipped when `session.worker_id` is not null).
      Files: `tests/voice-callback.test.ts` (new)
      Verify: `npm test` — all four new tests pass alongside existing tests.

- [ ] 5. **Investigate and document the DEP0205 warning.**
      Run `npm run agent:dev` briefly (then Ctrl-C) and confirm whether the warning appears. Check `agent/node_modules/tsx/dist/esm/api/index.cjs` for the `isFeatureSupported(n.moduleRegisterHooksCjsReload)` check. If the tsx version already supports `registerHooks` on Node 26.7.0 but the detection fails, check whether setting `NODE_OPTIONS=--no-deprecation` in `agent/.env.local` suppresses it without affecting behavior. If a newer tsx version fixes detection, update `tsx` in `agent/package.json` devDependencies and run `npm install --prefix agent && npm run agent:build` to verify. If not fixable without upgrading Node or tsx, add a one-line comment in `agent/package.json` documenting the source and that it is dev-only/harmless.
      Files: `agent/package.json` (comment or version bump), `agent/.env.local` (NODE_OPTIONS if appropriate)
      Verify: `npm run agent:build` passes. `npm test` passes.

---

## Digest

### Files to create or modify

| File | Change | Test coverage |
|------|--------|---------------|
| `supabase/migrations/20261213090000_voice_credit_window.sql` | New: add `p_expires_in interval DEFAULT '5 minutes'` to `reserve_ai_credit` | `tests/credits.test.ts` (runs via `migratedDb()`) |
| `lib/credits.ts` | `reserveCredit()`: pass `p_expires_in: "35 minutes"` for `operation === "voice"` | `tests/credits.test.ts`, `tests/voice-admission.test.ts` |
| `app/api/internal/voice/[id]/route.ts` | Add structured `console.error(JSON.stringify({...}))` in open-action error handler | `tests/voice-callback.test.ts` (new) |
| `tests/voice-callback.test.ts` | New: 4 test cases for valid open, 503 path, 409 path, assigned-worker skip | — (is the test file) |
| `agent/package.json` | Comment or tsx version bump for DEP0205 | `npm run agent:build` |

### Blocks verified today

- `lib/credits.ts` `reserveCredit()` — lines 4-24, calls `reserve_ai_credit` with 4 params currently
- `app/api/internal/voice/[id]/route.ts` — `admit()` call at line ~74, error handler at lines ~79-92, `HttpError(409)` at line ~65
- `supabase/migrations/20261126173940_ai_credits.sql` — `reserve_ai_credit` function, `v_now + INTERVAL '5 minutes'` hardcoded
- `supabase/migrations/20261128090000_billing_and_admin.sql` — replaces `reserve_ai_credit` with 4-arg version (cost parameter added)
- `supabase/migrations/20261213020000_ai_spend.sql` — `admit_ai_provider` checks `c.expires_at > ts`
- `tests/voice-admission.test.ts` — mock-fetch pattern to follow for new test
- `tests/billing-test-db.ts` — `migratedDb()` runs all `.sql` files sorted; new migration picked up automatically

### Build and test commands
- TypeScript check: `npm run typecheck`
- Agent build: `npm run agent:build`
- Tests: `npm test` (runs `tsx --test tests/*.test.ts`)
- Lint: `npm run lint`
