---
name: examify-ai-cost-management
description: Control Examify model spend, context limits, retries, rate limits and the lifecycle of AI credit reservations.
---

# Examify AI cost management

1. Trace `lib/credits.ts`, `lib/practice.ts` and `lib/voice-session.ts` into the migrated reserve, usage-limit and settle RPCs. Distinguish customer credits from provider tokens, audio duration and currency charges.
2. Map each billable provider call and fallback to its admission check, reservation ID, owner, expiry and final settlement. Account for existing-result replay, provider failure, worker reconnect and competing attempts.
3. Choose bounds for requests, time, context and any live test spend. Measure sanitized usage by operation and model. Where provider usage is unavailable, record the estimate and its assumptions. Customer credits alone do not enforce a provider-wide spend ceiling.

Trace `lib/ai-policy.ts` and `lib/ai-spend.ts` with `docs/ai/AI_COST_MANAGEMENT.md`. Test provider caps separately with `tests/ai-spend.test.ts` and `tests/voice-admission.test.ts`.

## Verification

Run `node --import tsx --test tests/credits.test.ts tests/billing-rules.test.ts`. Check insufficient balance, hourly throttling, duplicate settlement, expired hold and unsuccessful completion. Use isolated Postgres connections for locking claims.

## Security and completion

Keep billing policy server-authoritative. Never bypass admission for retries, log prompts for cost tracking or enable paid load tests without a target and spend ceiling. Use synthetic usage for cap testing.

If settlement is uncertain, inspect the reservation and committed result before retrying. Record outstanding holds and expiry. Done requires a bounded worst-case provider call count and proof the customer cannot be charged twice for the same completed operation.
