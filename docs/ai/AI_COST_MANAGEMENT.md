# AI cost management

PR-092, PR-093, PR-094, PR-095 and PR-097 cover the provider budget. Customer credits are accounted for separately. The estimates below use USD. Provider invoices remain the source for actual charges.

## Configure before enabling

1. Review `lib/ai-policy.ts` and [the local fixture](../../lib/ai-policy.local.json). Sample prices and limits are synthetic assumptions. Obtain owner-approved limits and check the exact provider model, supported structured outputs, context size, pricing, quota, data handling and voice costs. Record a new policy version whenever assumptions change.
2. Set the server-only `AI_POLICY_JSON` to a single JSON object matching the fixture structure. Start with `enabled` and `fallback` both false. Remove providers and capabilities that have no approval. A missing policy under production `NODE_ENV` or production `VERCEL_ENV`, or an invalid policy, blocks AI. This includes local `next start`. Development without an explicit policy uses the fixture and allows text model environment overrides.
3. Configure API keys separately. With both text models configured, OpenAI is primary. To use only Gemini, omit the OpenAI text block. To permit a second data recipient, explicitly enable fallback after privacy and quality review. Set the worker's `VOICE_AI_PROVIDER` and corresponding realtime model to match its approved web policy entry.
4. Verify the migration `20261213020000_ai_spend.sql`, grants and compatible worker in isolation. Keep all serving instances on the same policy. For a stricter limit, pause admissions during rollout so older instances cannot continue using higher limits. Verify with synthetic traffic and review the admin summary before resuming.

| Field                                  | Unit and use                                                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `version`                              | Identifier recorded per attempt. Keep the corresponding price sheet for reconciliation.                            |
| `day`, `month`, `userDay`, `userMonth` | Positive integer millionths of USD. One dollar equals 1,000,000. Calendar periods use UTC admission time.          |
| Provider `rpm`, `concurrency`          | Rolling 60-second starts and simultaneous active leases across that provider's models and operations.              |
| Text `input`, `cached`, `output`       | USD per million tokens. Cached tokens form part of input.                                                          |
| Voice `minute`                         | Millionths of USD per elapsed minute. Include audio, text and transcription in the assumed rate.                   |
| `maxInputBytes`                        | Default 64,000. Includes text instructions, data, schema and a 1,024-byte framing allowance.                       |
| `maxOutputTokens`, `voiceOutputTokens` | Defaults of 4,096 per text attempt and 1,024 per voice reply.                                                      |
| `timeoutMs`                            | Default 25,000 per text attempt, maximum 30,000. Two providers may consume twice that time plus database overhead. |

## Admission and settlement

The service reserves customer credits and hourly usage first. Unsettled text holds expire after five minutes. Voice reserves a 35-minute credit window for a session of up to 30 minutes. Questions and grading use the current zero-cost default in `lib/credits.ts`. Practice reserves the configured question-based charge. The first nonempty assistant checkpoint consumes the voice credit once. Ending without an assistant response releases it. Failed generation releases the customer hold and a failed grade also clears its grading lease. Hourly admission remains counted.

Every provider attempt gets a separate UUID. `admit_ai_provider` locks the singleton gate for bookkeeping, checks the active owner and credit operation, rejects duplicates and checks pause, cooldown, rate, active leases and all four budgets before insertion. The lock ends before provider I/O. The provider table stores owner, credit, purpose, model, version, timestamps, outcome, token counts when available and monetary estimates. Duration is finish time minus start time. Account deletion clears the owner reference. Neither prompts nor transcripts belong in the spend table.

- **Text** reserves the byte allowance actually computed for the request as a token proxy plus the maximum output. Oversized requests fail before dispatch. Reported usage costs round up to whole millionths using `(input - cached) * inputRate + cached * cachedRate + output * outputRate`. Gemini output includes reported thinking tokens. Unknown usage retains the reservation. Measured estimates can exceed the proxy.
- **Voice** reserves 30 minutes at each worker admission. Successful completion uses elapsed time up to 30 minutes. Other outcomes retain the full allowance. Available SDK token totals are diagnostic. A replacement worker needs a new allowance, even when the original provider usage is unknown.
- **Failures** leave the full allowance in place if finalization is uncertain. Text concurrency leases expire after two minutes and voice leases after 31 minutes. Expired leases stop blocking concurrency but still count against their admission period. The policy limits estimated exposure. Actual billing can diverge due to price changes, audio mix, missing usage, provider overhead or calls outside the app.

The text client disables SDK retries. An eligible outage, throttle or capacity denial can move to Gemini once under the same customer hold, after a new provider admission. Invalid structured output, rejected evidence, cancellation and exhausted budgets stop the operation. A provider cooldown is shared across instances through the database. A 429 honors numeric or date-based Retry-After where supplied. Busy and exhausted-budget responses use HTTP 429. Unavailable policy or metering prevents dispatch.

## Incident procedure

In Admin, review **AI usage and spending** for daily and monthly estimates, active or failed calls, unconfirmed allowances and cooldowns. Viewing requires admin access, analytics and billing visibility. An active super administrator with these permissions can pause or resume new admissions. The database records the action. Existing streams may continue. Keep disabled providers off in configuration as well.

For an unexplained increase, pause new admissions, inspect aggregate counts by model and purpose and compare the same UTC period with provider usage. Check outstanding allowances, fallback traffic and versioned rates. Preserve uncertain rows. Reconcile any discrepancy before resuming and recheck totals afterward. Provider-side limits, alerts, approved live rates and invoice reconciliation remain external checks.

Provider 401, 403 and 404 responses end the text request without dispatching its contents to another provider. Investigate the credential, permission or model setting. A denied first opening closes only an unassigned attempt or its own newly assigned worker row before releasing the hold. Another worker winning the assignment prevents that release. An uncertain database outcome can leave an unopened hold until expiry.
