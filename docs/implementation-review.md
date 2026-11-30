# ExamiFy implementation review

Historical report: the Firebase-shaped adapters, Vapi configuration and device-only scratchpad described below have since been removed. See [the current correction report](supabase-correction-report.md) for current verification and provider blockers.

## Release status

| Status                                | Evidence                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Implemented**                       | Exact PR #2 frontend at commit `f01e2ab3f963bbfc8e5baf381b774447ef528fab`. Backend adapters connect its auth, interview, voice and feedback interfaces to Supabase and LiveKit.                                                                                                                                                                                                                                       |
| **Verified**                          | Six migrations on hosted Supabase. Two hosted accounts verified ownership and session isolation. Hosted Supabase passed confirmation, current-password enforcement and password recovery using a temporary account. The local stack also passed the PKCE email flows through Mailpit. Chromium checked the original PR frontend. Live Gemini generated questions and grading after OpenAI reported exhausted credits. |
| **Partially implemented or verified** | The PR #2 UI uses browser-local device preferences and scratchpad, and it has no credit history tab. The corresponding backend endpoints remain available. Voice can use OpenAI or Gemini Live through the worker. The Gemini Live verification generated and stored a real assistant turn and settled one voice credit.                                                                                              |
| **Blocked**                           | OpenAI returned HTTP 429 with `credit_balance_exhausted`. Text generation falls back to Gemini. OpenAI-only verification can wait for a funded key.                                                                                                                                                                                                                                                                   |
| **Pending manual configuration**      | Google is disabled in hosted Supabase Auth. Hosted email signup and confirmation are enabled. Configure OAuth, an SMTP sender, and the final HTTPS origin. Then verify confirmation delivery, Google consent and linking, and deployed voice calls.                                                                                                                                                                   |

## Requirements and changes

- **Existing backend** included Supabase SSR and privileged clients, ownership-based policies, profile and preference creation, interview and dashboard APIs, scratchpad, worker fencing, PDF, and an hourly limiter. The repository had a JSON landing route and a reset page. The other product pages and the 20-credit allocation were absent.
- **Auth** uses Supabase for sessions and identity linking. Browser session cookies are HttpOnly and use Secure on HTTPS. The dashboard and workspace require an authenticated user. Auth errors distinguish credential, email confirmation, and retry conditions. The account sessions endpoint now reads limited metadata from the authenticated user's active sessions.
- **Credits** grant 20 once per account and serialize reservations and settlement per account. Holds release on failure and expire after five minutes if a process cannot settle them. Question and grading results commit with their deduction in PostgreSQL. Voice consumes a credit when the first assistant response is recorded. The grant table supports future credit sources with an idempotent external reference. The existing per-operation hourly limit still applies.
- **Database** separates client and privileged credentials. Only the owning authenticated user can read their credit usage. Service-only functions require the backend credential. PostgreSQL integration for active sessions depends on the Supabase `auth.sessions` schema and should be checked after platform upgrades.
- **Previous requirements** describe raw WebSocket endpoints and a Google ID-token response shape. The browser uses LiveKit room tokens and Supabase PKCE OAuth, consistent with the current project architecture. The original UI imports are served by backend and transport adapters in `firebase/`, `lib/actions/`, and `lib/vapi.sdk.ts`. New transcript turns carry elapsed timestamps. Previously stored turns retain their original data.

### Migrations and files

- `20261126173940_ai_credits.sql` adds the signup trigger and backfill, credit ledger, atomic reservations, and credited question, voice, and grading RPCs. Applied locally and hosted.
- `20261126174938_account_credit_views.sql` adds service-only balance and active-session queries. Applied locally and hosted.
- `20261126182351_atomic_voice_setup.sql` links generated questions and settles their credit in the same transaction, after validating the assigned worker's lease. Applied and verified locally and on hosted Supabase.
- PR #2 browser routes, components, styles and design assets were copied from the exact Git tree. The JSON health handler now lives at `app/api/health/route.ts`. The Next.js rewrite preserves root JSON health requests.
- Auth, settings, and credits use `app/api/auth/`, `app/auth/callback/route.ts`, `app/api/settings/`, `app/api/credits/route.ts`, `lib/db.ts`, and `proxy.ts`. AI and voice changes use `lib/credits.ts`, `lib/practice.ts`, `lib/ai.ts`, `lib/voice-session.ts`, `lib/voice-client.ts`, `app/api/internal/voice/`, and `agent/src/main.ts`.
- Verification lives in `tests/credits.test.ts`, `scripts/check-auth.mjs`, `scripts/ai-fixture.mjs`, `scripts/check-http.mjs`, and `eslint.config.mjs`. ESLint dependencies are development-only and pinned.

Hosted current-password protection is enabled. A temporary hosted account verified that missing and incorrect current passwords are rejected, correct current passwords work, and a verified recovery token allows a reset. The hosted test exercised tokens issued by Supabase and did not send an email. Supabase Security Advisor reported leaked-password protection disabled. It also reported two private tables with RLS and zero client policies. Those tables are deliberately inaccessible to client roles.

### Launch assessment

1. **Is the app fully functional?** The core interview and feedback flows work with the configured Gemini services. Public launch still depends on hosted Google OAuth, email delivery, and deployment verification.
2. **Is Supabase correctly integrated?** The hosted database, migrations, RLS, session isolation, and password enforcement passed checks. Hosted email delivery and Google are external configuration items.
3. **Do the sign-in methods work?** Email sign-in, confirmation tokens, password recovery, and logout passed. Google OAuth uses the Supabase implementation and requires a Google client to complete consent and identity-linking tests.
4. **Does the credit system work?** The database enforces the 20-credit grant, ownership, atomic deductions, expiry and release, and usage history. Question, voice, and grading credit checks passed.
5. **What remains?** Google client credentials, an SMTP sender and test mailbox, the final HTTPS origin, and verification against the deployed services.
6. **What should the owner do?** Follow the provider settings below, then run hosted signup, Google sign-in, and recovery with a real test account. Keep provider secrets in their respective dashboards or deployment environment settings.

## Run and verify

Run from the repository root with Node installed. The local Supabase stack sends recovery mail to Mailpit and skips signup confirmation by default. With confirmation enabled on an isolated local stack, run the auth check using `--confirm-email --require-current-password`.

```powershell
npm ci
npm --prefix agent ci
npx supabase start
npx supabase migration up
npm run lint
npm run typecheck
npm test
npm run build
npm run agent:build
npm run check
node scripts/check-auth.mjs
node scripts/check-auth.mjs --browser
node scripts/check-auth.mjs --ai-fixture
node scripts/check-auth.mjs --voice-setup-fixture
npm audit --omit=dev
```

The loopback provider test verified five questions, one grading call across three concurrent requests, PDF export, and two successful credit deductions. Separate PostgreSQL connections admitted exactly 20 of 24 simultaneous holds. The real provider outage returned HTTP 503, released the hold, and left all 20 credits available.

The voice setup fixture verified that a stale worker cannot save an interview and that retrying from the assigned worker generates questions once. A separate PostgreSQL check on hosted Supabase verified the new RPC permissions, atomic interview link, and one question credit deduction.

A live Chromium practice call used a synthetic spoken answer as the microphone input. It persisted assistant and candidate transcript turns, ended through the original UI, opened the five-skill feedback report, and charged one voice credit and one grading credit. To reproduce it, set `EXAMIFY_TEST_MICROPHONE_WAV` to a local PCM WAV before running `node scripts/check-auth.mjs --browser --voice`.

Run `node scripts/check-auth.mjs --ai` to exercise the configured AI providers. With a funded OpenAI key the same check can exercise OpenAI. Run `node scripts/check-auth.mjs --browser --voice` after building the web app and worker to verify Gemini Live on a temporary Chromium identity and isolated worker registration. For manual voice testing, start the app and worker and use the existing voice page.

## Provider and deployment setup

### Environment variables

Use the Git-ignored `.env` for the Next.js app, or the secret settings of the hosting service. The hosted Supabase values are already present locally.

| Variable                                               | Value                                                                                                          |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `APP_URL`                                              | Exact web origin. Use `http://localhost:3000` for local development and the final HTTPS origin for production. |
| `NEXT_PUBLIC_SUPABASE_URL`                             | `https://mndgxoalemnwlrwjqpjf.supabase.co`                                                                     |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`                 | Supabase Project Settings → API Keys → Publishable key                                                         |
| `SUPABASE_SECRET_KEY`                                  | Supabase Project Settings → API Keys → Secret key. Set on the web server.                                      |
| `OPENAI_API_KEY`                                       | Optional for text if Gemini is configured. Set a funded OpenAI project key to use it as the primary provider.  |
| `GEMINI_API_KEY`                                       | Optional fallback for text. Obtained from Google AI Studio.                                                    |
| `GEMINI_TEXT_MODEL`                                    | Defaults to `gemini-3.1-flash-lite`.                                                                           |
| `OPENAI_TEXT_MODEL`                                    | Optional override. Defaults to `gpt-4.1-mini`.                                                                 |
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | LiveKit Cloud project's WebSocket URL and server API credentials                                               |
| `AGENT_CALLBACK_SECRET`                                | Shared random secret between the web and worker services                                                       |

The worker reads `APP_URL`, `AGENT_CALLBACK_SECRET`, the three LiveKit settings, and the selected voice provider's key. For Gemini Live, set `VOICE_AI_PROVIDER=gemini` and `GEMINI_API_KEY` in `agent/.env.local` or the worker's deployment secrets. `GEMINI_REALTIME_MODEL` defaults to `gemini-3.8-live`. The default OpenAI voice uses `OPENAI_API_KEY` and optionally `OPENAI_REALTIME_MODEL`. Choose the voice provider before starting a session. Generate a new matching callback secret for a new deployment.

### Provider dashboard steps

1. The local web and worker environments already use the configured Gemini key for text fallback and Gemini Live voice. Set the same environment variables on your hosting services. Restart processes after changing env settings. [OpenAI API billing](https://platform.openai.com/settings/organization/billing/) · [OpenAI API keys](https://platform.openai.com/api-keys)
2. In Google Cloud Console, configure the consent screen and create an OAuth client of type **Web application**. Add the exact authorized redirect URI `https://mndgxoalemnwlrwjqpjf.supabase.co/auth/v1/callback`. Add test accounts if Google is in testing mode. In Supabase Auth → Sign In / Providers → Google, enable Google and enter that OAuth client ID and secret. [Supabase Google sign-in](https://supabase.com/docs/guides/auth/social-sign-in/auth-google)
3. In Supabase Auth → URL Configuration, set the Site URL to the deployed web origin. Add `<production-origin>/auth/callback` and, if needed, `http://localhost:3000/auth/callback` as exact allowed redirects. Keep email confirmation enabled. [Supabase redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)
4. Verify a sender domain and create SMTP credentials with your mail provider. In Supabase Auth → SMTP, configure the host, port, username, password, sender address, and sender name. Test signup confirmation and password reset with a reachable inbox. Enable leaked-password protection if your Supabase plan supports it. Hosted Supabase already requires current passwords for standard password changes. Supabase recovery sessions can set a new password after email verification. [Supabase SMTP setup](https://supabase.com/docs/guides/auth/auth-smtp) · [Supabase password security](https://supabase.com/docs/guides/auth/password-security)
5. Use the configured LiveKit project or generate a project API key and secret in LiveKit Cloud. Give both processes matching LiveKit settings and callback secrets. The worker's `APP_URL` must be reachable from the worker. [LiveKit Cloud](https://cloud.livekit.io/)

### Deployment commands

```powershell
# Local web, then agent in a second shell
npm run dev
npm run agent:dev

# Hosted migration preview and application for future changes
npx supabase login
npx supabase link --project-ref mndgxoalemnwlrwjqpjf
npx supabase db push --remote --dry-run --skip-vault
npx supabase db push --remote --skip-vault

# Production web process
npm run build
npm run start

# Production voice worker on a trusted container host
docker build -t examify-agent agent
docker run --rm --env-file agent/.env.local examify-agent
```

Use the final HTTPS web origin for `APP_URL` on both services. In Docker, a worker cannot use its own localhost to reach the web server. Once deployed, verify a new signup, Google consent and existing-email linking, email confirmation and recovery, voice setup and practice, PDF download, and the expected balance.
