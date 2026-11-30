# ExamiFy

A Next.js interview practice app using Supabase Auth and Postgres, OpenAI questions and feedback with Gemini fallback, and a TypeScript LiveKit Agents worker.

## Requirements

- Node.js 22.22.2 or newer on the 22.x line, 24.15.0 or newer on the 24.x line, or Node.js 26 and later
- npm 12.0.2 for the checked-in install-script policy
- A Supabase development project
- An OpenAI API key with available balance or a Gemini API key
- LiveKit Cloud project for voice

[Security release gates and credential setup](docs/security-remediation/deployment-checklist.md)

## First-time setup in Windows PowerShell

1. Create a Supabase project at [supabase.com/dashboard](https://supabase.com/dashboard). Select an appropriate nearby region and keep its database password private.
2. In **Authentication → Sign In / Providers**, enable Email. For development set the site URL to `http://localhost:3000` and allow `http://localhost:3000/auth/callback` as a redirect URL. Email confirmation is disabled by the local Supabase CLI config for convenient development. Turn confirmation on and configure a custom SMTP provider before allowing public signups.
3. To enable Google sign-in, turn on Google in Supabase Auth. Create a Web OAuth client in Google Cloud and add the exact callback URL shown in Supabase. Save the Google client ID and secret in its Google provider settings.
4. Create an OpenAI API key at [platform.openai.com/api-keys](https://platform.openai.com/api-keys). OpenAI API billing is separate from a ChatGPT subscription.
5. Create a development project at [cloud.livekit.io](https://cloud.livekit.io/) and save its URL, API key, and API secret. Voice uses OpenAI Realtime by default. For Gemini Live, set `VOICE_AI_PROVIDER=gemini` and `GEMINI_API_KEY` in the worker environment.
6. Copy the environment templates and edit locally:

```powershell
Copy-Item .env.example .env.local
Copy-Item agent/.env.example agent/.env.local
```

Set both `AGENT_CALLBACK_SECRET` values to the same random string. Set `APP_URL=http://localhost:3000` in both. Fill Supabase **Project URL** and **publishable key** under **Project Settings → API Keys**, the project secret key as `SUPABASE_SECRET_KEY`, the OpenAI key, and LiveKit URL/key/secret. Never prefix a secret key with `NEXT_PUBLIC_` or commit it. 7. Apply the database migration from the project directory:

```powershell
npx supabase login
npx supabase link --project-ref YOUR_PROJECT_REF
npx supabase db push --remote
```

On the first schema push, inspect the migration summary before confirming. CLI v3 requires `--remote` for hosted changes. The migration itself is committed under `supabase/migrations`. 8. Install and launch:

```powershell
npm ci
npm --prefix agent ci
npm run dev
```

In another PowerShell window, run `npm run agent:dev`. Create a confirmed test account before testing hosted voice.

## Checks

```powershell
npm run lint
npm run typecheck
npm test
npm run build
npm run agent:build
npm audit --omit=dev
npm run check
npm run check:voice
node scripts/check-auth.mjs --browser
node scripts/check-auth.mjs --ai-fixture
```

`npm run check` starts a local server and checks that protected reads require a session, cross-origin writes are denied, the worker endpoint requires its private credential, and auth callback/reset routes respond. `npm run check:voice` opens a temporary browser page to test auth, question creation, voice setup, practice calls, mute, captions, session recovery, and retry scoring. Provider credentials are required for live sessions. A confirmed test account is required. Chromium is used when available.

The database is the hosted Supabase project; Docker is not needed for development or tests. `npm test` runs every migration against an in-memory Postgres (PGlite). Apply and inspect migrations on the linked project with:

```powershell
npm run db:push        # supabase db push --remote (applies pending migrations only)
npm run db:migrations  # supabase migration list --remote
```

Supabase CLI v3 targets a local Docker stack unless `--remote` is passed, so plain `supabase db push` fails with `ECONNREFUSED 127.0.0.1:54322`. If your network blocks the Postgres pooler port, paste the pending migration into the dashboard SQL editor, then record it with `npx supabase migration repair --status applied <version> --remote`. The migration history is additive: do not edit a migration after it has been applied. `supabase/baseline/examify_full_schema.sql` is the merged schema for reading or for a brand new project only.

Docker is only an optional way to run the voice worker in production (`agent/Dockerfile`, see Deployment). A local Supabase stack (`npx supabase start`) is possible but unsupported by these docs.

## API

- `POST /api/auth/signup|signin|google|forgot|password|signout`, `GET /api/auth/me`, `GET /api/profile`, `PATCH|DELETE /api/profile`
- `GET|POST /api/interviews`, `GET /api/interviews/:id`, `POST` routes for `start`, `complete`, and `retake`, and `GET` routes for interview feedback and PDF export
- `GET /api/dashboard`, `GET /api/search?q=...`, `GET /api/settings`, and profile, preferences, password, sessions, and account settings routes
- `GET /api/attempts`, `GET|PATCH|POST /api/attempts/:id`. Add `?recover=1` to reconcile a stale room before grading. Attempt transcripts, reports, and scratchpads are private.
- `POST /api/voice` or `/api/voice-setup/sessions` creates an authenticated LiveKit room and short-lived participant token. LiveKit handles audio transport and signaling; this project does not expose the raw WebSocket protocol described in the design doc. The browser adapter is exported at `lib/voice-client.ts`.
- `/api/internal/voice/:id` is reserved for the voice worker, authenticated with `AGENT_CALLBACK_SECRET` plus per-worker fencing.

Every account receives 20 complimentary AI credits once. Question generation, voice, and grading each use one credit when they produce a result. The hourly limiter also applies. The authenticated `GET /api/credits` endpoint provides the available balance and usage history.

## Structure

```text
app/                      Next.js route handlers and auth callback
agent/src/                 LiveKit Agents voice worker
lib/                       AI, auth/database access, validation, reports, and voice session logic
scripts/                   Local browser and HTTP verification
supabase/migrations/       Versioned Postgres schema and RLS
tests/                     Database isolation and validation tests
.agents/skills/             Requested project-local skill copies
CODEX_EVIDENCE_PACK.md     Implementation and verification record
```

The browser UI originated in [PR #2](https://github.com/Amartya-007/Examify/pull/2). Explicit API helpers connect authentication, preferences and interview notes to Supabase; LiveKit handles voice. See the [Supabase correction report](docs/supabase-correction-report.md) for the latest evidence, limitations, file inventory and exact provider configuration steps. The implementation review and original evidence pack record earlier states.

## Billing and admin

Credits, payments and the admin dashboard run on Supabase plus Razorpay. Prices and credit rules live in `lib/billing/config.ts` (2 credits per question, 20 free on sign-up).

See [Billing operations and production readiness](docs/billing-operations.md) for the payment lifecycle, receipt and refund behavior, security controls, environment setup, migration sequence, deployment checklist, and known limitations.

1. Apply the new migrations (`npm run db:push`).
2. Create the Pro monthly INR (₹449) and yearly INR (₹4,499) plans in Razorpay Dashboard → Subscriptions → Plans in Test Mode and Live Mode. Copy their Plan IDs into `RAZORPAY_PLAN_PRO_MONTH` and `RAZORPAY_PLAN_PRO_YEAR`. Add the Razorpay keys and webhook secret from `.env.example`. The server API keys also need Subscription API access.
3. Follow the [staff onboarding and RBAC rollout guide](docs/admin-access.md) to verify the initial Super Admin, configure custom roles, and invite staff.

A practice interview is charged when its voice session opens and refunded automatically if the interviewer never speaks. The voice setup call is free. Suspension restricts existing sessions immediately. Blocked users retain access to their historical receipts, subscription cancellation and account deletion.
