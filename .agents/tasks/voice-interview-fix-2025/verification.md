# Voice Interview Fix — Integration Verification

## Date

2026-12-13 (convergence run, second iteration — verdict.json findings addressed)

## Commits verified

- `6ad3626` fix: extend voice credit window and add error logging
- `7406da5` test: add voice callback regression tests
- `c684f98` chore: document or fix DEP0205 agent dev warning
- (this commit) fix: address verdict findings — real expiry test, credit_expired log category

## Commands run and results

### 1. `npm run typecheck`

```
✓ Types generated successfully
exit code 0
```

Zero TypeScript errors across the web app and all shared libs.

### 2. `npm run agent:build`

```
exit code 0
```

Agent TypeScript compiled cleanly to `agent/dist/main.js`.

### 3. `npm test`

```
ℹ tests 185
ℹ pass 185
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 37296.718
exit code 0
```

All 185 tests pass, including:
- `tests/voice-callback.test.ts` — 5 regression tests (valid open, unrecognized-status 503 cleanup, **new** invalid-status 409 cleanup, 409 replay, assigned-worker guard)
- `tests/credits.test.ts` — exercises `reserve_ai_credit` via PGlite including new migration `20261213090000_voice_credit_window.sql`
- `tests/voice-admission.test.ts` — voice admission policy tests
- `tests/ai-spend.test.ts` — AI spend accounting tests

The new test (b2) confirmed `errorCategory:"credit_expired"` appears in the structured log for the `{status:"invalid"}` path (visible in test run output).

### 4. `npm run lint`

```
exit code 0
```

No lint errors.

## Verdict findings addressed

| Finding | Fix | Verification |
|---------|-----|-------------|
| Test (b) used `{status:"expired"}` (synthetic, not real) | Renamed to "unrecognized status" with updated comment; added new test (b2) with `{status:"invalid"}` asserting HTTP 409 + cleanup | ✅ both tests pass |
| `errorCategory:"conflict"` logged for real expiry (409 from admit) | Added `fromAdmit` boolean flag; now logs `"credit_expired"` for 409 thrown by `admit()` | ✅ confirmed in test run log output |
| `admit()` maps `invalid` and `duplicate` to same 409 (possible gap) | Documented: the `if (!session.worker_id)` guard already prevents cleanup when a session is live under another worker; `duplicate` with `worker_id=null` is a degenerate state where cleanup is correct | ✅ no behavior change needed |

## Full check table

| FEAT | Change | Status |
|------|--------|--------|
| DB migration | `supabase/migrations/20261213090000_voice_credit_window.sql` — adds `p_expires_in INTERVAL DEFAULT '5 minutes'` to `reserve_ai_credit` | ✅ picked up by `migratedDb()`, covered by `tests/credits.test.ts` |
| `lib/credits.ts` | `reserveCredit()` passes `p_expires_in: "35 minutes"` for `operation === "voice"` | ✅ typecheck clean, test suite passes |
| `app/api/internal/voice/[id]/route.ts` | `fromAdmit` flag distinguishes `"credit_expired"` from `"conflict"` in structured log | ✅ covered by `tests/voice-callback.test.ts` |
| `tests/voice-callback.test.ts` | 5 regression tests including real expiry path `{status:"invalid"}` → 409 | ✅ 5/5 pass |
| `agent/package.json` | `_comments.DEP0205` documents the warning source and harmlessness | ✅ agent build passes |
