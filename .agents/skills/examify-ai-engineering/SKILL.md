---
name: examify-ai-engineering
description: Evaluate or change Examify question generation, transcript grading, provider fallback, LiveKit voice behavior and model-output trust boundaries.
---

# Examify AI engineering

1. Trace `lib/ai.ts`, `lib/interviews.ts`, `lib/practice.ts` and `agent/src/main.ts`. Identify the text or realtime path, prompt version, schema and persisted artifact. Use `scripts/ai-fixture.mjs` for local provider-shaped responses.
2. Keep instructions separate from untrusted interview text. Validate output with the existing Zod schema and check ownership before persistence. Treat model output as data. Keep privileged actions and service credentials outside model control.
3. Build a synthetic evaluation set with expected structure, grounding and failure outcomes. Include harmless instruction-like interview text, insufficient evidence, malformed replies, provider failure and truncation. Compare old and proposed behavior on identical cases and record the scoring rule.

Use `docs/ai/AI_EVALUATIONS.md` with `tests/ai-evaluations.test.ts` and `agent/src/voice-policy.ts`. A second provider needs its own budget admission under the same customer operation.

## Verification

Run `node --import tsx --test tests/interviews.test.ts` for existing domain behavior. The AI fixture supplies successful OpenAI-shaped replies. For timeout, invalid output and Gemini fallback, use isolated mock transports with synthetic keys for every enabled provider. Confirm the same customer hold covers fallback and both provider attempts have separate spend admission. After terminal failure, check for an absent artifact, released hold and grading lease where applicable, and retained hourly admission count. Run `npm run agent:build` for worker changes. Record live voice results only from an authorized test room.

## Security and completion

Use synthetic transcripts. Never send private recordings, credentials or real interview history to an evaluator. Scope any live provider run to a named model, request limit and approved budget. Do not let evaluated content issue tool calls.

On invalid or unavailable output, preserve the application error contract and check reservation release with the cost skill. Done requires reproducible eval inputs, expected and actual outcomes, provider label and passing regression evidence.
