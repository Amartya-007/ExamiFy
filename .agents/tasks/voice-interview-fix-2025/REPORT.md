# Voice Interview Fix — Investigation Report

## Execution Flow Diagram

```
Frontend
  └─► POST /api/voice (app/api/voice/route.ts)
        ├─ authenticated() — session auth
        ├─ reserveCredit(owner, attemptId, "voice", cost)  ← lib/credits.ts
        │    └─ db.rpc("reserve_ai_credit", {...})         ← 5-min expiry ← ROOT CAUSE
        ├─ db.from("attempts").insert(...)                 ← new attempt row, worker_id=NULL
        └─ returns { id, url, token }                      ← LiveKit JWT

LiveKit Cloud
  └─► dispatches job to examify-interviewer worker

agent/src/main.ts (compiled → agent/dist/main.js)
  └─► requestCallback({ action:"open", provider, model })
        └─► POST /api/internal/voice/[attemptId]  (12s timeout)

POST /api/internal/voice/[attemptId] (app/api/internal/voice/[id]/route.ts)
  ├─ job() — auth + load attempt (worker_id=null, ended_at=null)
  ├─ cmd.action === "open"
  │    ├─ activeAiPolicy() — reads AI_POLICY_JSON or lib/ai-policy.local.json
  │    ├─ admit(policy, {owner, credit:attemptId}, worker, "voice", provider, model, reserve)
  │    │    └─ db.rpc("admit_ai_provider", {...})
  │    │         ├─ checks ai_credit_usage: state='reserved' AND expires_at > NOW()  ← FAILS if >5min
  │    │         │   OR state='consumed'
  │    │         ├─ if invalid → returns {"status":"invalid"}
  │    │         └─ admit() throws unavailable() → HttpError(503)
  │    └─ catch(error):
  │         ├─ session.worker_id is null → cleanup:
  │         │    db.UPDATE attempts SET ended_at=NOW()
  │         │    WHERE id=X AND owner_id=Y AND worker_id IS NULL AND ended_at IS NULL
  │         ├─ if cleanup succeeds → releaseCredit(attemptId)  ← lib/credits.ts
  │         └─ throw error → HTTP 503

LiveKit Cloud (auto-retry same job)
  └─► requestCallback({ action:"open", ... }) again (same attemptId)

POST /api/internal/voice/[attemptId] (second call)
  ├─ job() — loads attempt again
  │    └─ attempt now has ended_at SET (from cleanup above)
  ├─ cmd.action === "open"
  │    └─ if (session.ended_at) throw new HttpError(409, "Session finished.")
  └─► HTTP 409

agent/src/main.ts
  └─ first error: Error("Callback unavailable")       ← line 54, retryable=false for "open"
  └─ second error: RangeError("Callback rejected: 409") ← line 53
  └─ job exits: reason "job crashed"
```

## Confirmed Root Cause: HTTP 503

**File:** `app/api/internal/voice/[id]/route.ts`  
**Function:** `POST` handler, `cmd.action === "open"` branch  
**Underlying call chain:** `admit()` in `lib/ai-spend.ts` → `db.rpc("admit_ai_provider")` in `supabase/migrations/20261213020000_ai_spend.sql`

**Exact failure condition:**

In `lib/voice-session.ts`, `reserveCredit(owner, id, "voice", cost)` calls `reserve_ai_credit` which inserts an `ai_credit_usage` row with:
```sql
expires_at = NOW() + INTERVAL '5 minutes'
```

In `admit_ai_provider`, the voice credit validity check is:
```sql
(c.state='reserved' AND c.expires_at>ts) OR (p_purpose='voice' AND c.state='consumed')
```

If the LiveKit worker takes more than 5 minutes from when the user clicks "Start Interview" to when the agent calls `requestCallback({action:"open"})`, `expires_at < ts` → the check fails → `admit_ai_provider` returns `{"status":"invalid"}` → `admit()` throws `unavailable()` → `HttpError(503, "AI is temporarily unavailable.")`.

**This is confirmed by the error sequence:** The `open` action has `retryable = false` in the agent (only `checkpoint`/`end` retry). So one 503 → agent throws `Error("Callback unavailable")` → job crashes.

**Contributing factors to the 5-minute race:**
- LiveKit job queue depth and worker startup time
- Agent TypeScript compilation time (`npm run agent:dev` compiles first)
- Network latency to LiveKit Cloud
- Supabase DB cold start

## Confirmed Root Cause: HTTP 409

After the 503, the route's error handler:
```typescript
if (!session.worker_id) {
  db.from("attempts").update({ ended_at: ... })
    .eq("id", session.id).eq("owner_id", session.owner_id)
    .is("worker_id", null).is("ended_at", null)
  // if 1 row updated → releaseCredit(session.id)
}
throw error  // → 503
```

This sets `ended_at` on the attempt. When LiveKit auto-retries the same job, the route loads the attempt and hits:
```typescript
if (session.ended_at) throw new HttpError(409, "Session finished.");
```
→ HTTP 409.

The 409 is a **correct** response to a legitimately closed session — the problem is that the session was closed incorrectly by the 503 failure.

## Other 503 Paths (Not the Active Cause)

These exist in the route but are NOT responsible for the observed failure:

| Source | Condition | Status |
|--------|-----------|--------|
| `activeAiPolicy()` → `aiPolicy()` throw | `AI_POLICY_JSON` absent in production OR malformed | Not triggered in dev (falls back to local JSON) |
| `activeAiPolicy()` throw | `config.enabled === false` | Not triggered (local policy has `enabled: true`) |
| `admit()` → `unavailable()` | Supabase RPC error (DB unreachable) | Not indicated by logs |
| `admit()` → `unavailable()` | `admit_ai_provider` returns `"paused"` | Not indicated |

## Fix: Extend Voice Credit Expiry

**Smallest correct fix:** Change `reserve_ai_credit` to accept an optional `p_expires_in interval` parameter (DEFAULT `'5 minutes'`). Pass `'35 minutes'` for voice reservations. This matches `open_credited_voice_job`'s `job.created_at > NOW() - INTERVAL '30 minutes'` window plus 5 minutes buffer.

No change to the cleanup logic is needed — it is correct. The agent's `requestCallback` already handles the case properly once the credit is valid.

**Why not 30 minutes exactly?** `open_credited_voice_job` checks `job.created_at > NOW() - INTERVAL '30 minutes'`, meaning an attempt created exactly 30 minutes ago would be rejected. Using 35 minutes gives 5 minutes of buffer for any clock drift or processing latency.

## DEP0205 Warning

The `module.register()` deprecation warning comes from `tsx@4.23.15` in the agent dev process. The code path in `agent/node_modules/tsx/dist/esm/api/index.cjs` calls `R.register(...)` (i.e., `module.register()`) when `isFeatureSupported(n.moduleRegisterHooksCjsReload)` evaluates to false. On Node v26.7.0, `module.registerHooks` exists but tsx's feature detection may not recognize this Node version. This is a **dev-only issue** — `npm run agent:dev` runs `tsc` then `node dist/main.js dev`, but `tsx` is only invoked as a build tool, not at runtime. The compiled `dist/main.js` does not use tsx at all. This warning does not affect production behavior.

## Implementation Plan

See FEAT-001.json, FEAT-002.json, FEAT-003.json for ordered steps.

**FEAT-001 (critical):** Extend voice credit window via new migration + update credits.ts + add error logging.  
**FEAT-002 (important):** Add regression tests for the 503→409 scenario.  
**FEAT-003 (minor):** Investigate and document/fix DEP0205 warning.
