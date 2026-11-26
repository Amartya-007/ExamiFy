# ExamiFy backend

A new Next.js backend for the ExamiFy UI planned in PR #2, using Supabase Auth and Postgres, OpenAI for questions and reports, and a TypeScript LiveKit Agents worker. The UI is not integrated yet.

## Requirements

- Node.js 22.13 or newer
- A Supabase development project
- OpenAI API key with API billing enabled
- LiveKit Cloud project for voice

## First-time setup in Windows PowerShell

1. Create a Supabase project at [supabase.com/dashboard](https://supabase.com/dashboard). Select an appropriate nearby region and keep its database password private.
2. In **Authentication → Sign In / Providers**, enable Email. For development set the site URL to `http://localhost:3000` and allow `http://localhost:3000/auth/callback` as a redirect URL. Email confirmation is disabled by the local Supabase CLI config for convenient development. Turn confirmation on and configure a custom SMTP provider before allowing public signups.
3. To enable Google sign-in, turn on Google in Supabase Auth. Create a Web OAuth client in Google Cloud and add the exact callback URL shown in Supabase. Save the Google client ID and secret in its Google provider settings.
4. Create an OpenAI API key at [platform.openai.com/api-keys](https://platform.openai.com/api-keys). OpenAI API billing is separate from a ChatGPT subscription.
5. Create a development project at [cloud.livekit.io](https://cloud.livekit.io/) and save its URL, API key, and API secret. Voice uses OpenAI Realtime and is billed independently by OpenAI and LiveKit.
6. Copy the environment templates and edit locally:

```powershell
Copy-Item .env.example .env.local
Copy-Item agent/.env.example agent/.env.local
```

Set both `AGENT_CALLBACK_SECRET` values to the same random string. Set `APP_URL=http://localhost:3000` in both. Fill Supabase **Project URL** and **publishable key** under **Project Settings → API Keys**, the project secret key as `SUPABASE_SECRET_KEY`, the OpenAI key, and LiveKit URL/key/secret. Never prefix a secret key with `NEXT_PUBLIC_` or commit it.
7. Apply the database migration from the project directory:

```powershell
npx supabase login
npx supabase link --project-ref YOUR_PROJECT_REF
npx supabase db push --remote
```

On the first schema push, inspect the migration summary before confirming. CLI v3 requires `--remote` for hosted changes. The migration itself is committed under `supabase/migrations`.
8. Install and launch:

```powershell
npm ci
npm --prefix agent ci
npm run dev
```

In another PowerShell window, run `npm run agent:dev`. Create a confirmed test account on the UI once the PR screens are integrated.

## Checks

```powershell
npm run typecheck
npm test
npm run build
npm run agent:build
npm audit --omit=dev
npm run check
npm run check:voice
npm run check:voice -- --browser
``

`npm run check` starts a local server and checks that protected reads require a session, cross-origin writes are denied, the worker endpoint requires its private credential, and auth callback/reset routes respond. `npm run check:voice` opens a temporary browser page to test auth, question creation, voice setup, practice calls, mute, captions, session recovery, and retry scoring. Provider credentials are required for live sessions. A confirmed test account is required. Chromium is used when available.

For local development, Docker Desktop must be running. Start Supabase and apply the checked-in migrations with:

```powershell
npx supabase start
npx supabase migration up
```

The migration command is safe to rerun; it applies only pending migrations. Use `npx supabase migration list` to verify the local ledger. The project migration history is additive: do not edit a migration after it has been applied to a database.

## API

- `POST /api/auth/signup|signin|google|forgot|password|signout`, `GET /api/auth/me`, `GET /api/profile`, `PATCH|DELETE /api/profile`
- `GET|POST /api/interviews`, `GET /api/interviews/:id`, `POST` routes for `start`, `complete`, and `retake`, and `GET` routes for interview feedback and PDF export
- `GET /api/dashboard`, `GET /api/search?q=...`, `GET /api/settings`, and profile, preferences, password, sessions, and account settings routes
- `GET /api/attempts`, `GET|PATCH|POST /api/attempts/:id`. Add `?recover=1` to reconcile a stale room before grading. Attempt transcripts, reports, and scratchpads are private.
- `POST /api/voice` or `/api/voice-setup/sessions` creates an authenticated LiveKit room and short-lived participant token. LiveKit handles audio transport and signaling; this project does not expose the raw WebSocket protocol described in the design doc. The browser adapter is exported at `lib/voice-client.ts`.
- `/api/internal/voice/:id` is reserved for the voice worker, authenticated with `AGENT_CALLBACK_SECRET` plus per-worker fencing.

The limiter allows 12 voice, question-generation, and report-grading requests per account, per operation, per hour.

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

The browser UI from PR #2 is still separate. Its forms should send the documented camelCase payloads in `docs/examify_backend_spec_prompt.md`; route handlers map those values to the existing database and AI generator fields.

See [CODEX_EVIDENCE_PACK.md](CODEX_EVIDENCE_PACK.md) for verified outcomes and pending hosted checks.
