# Supabase correction report — 27 November 2026

## Outcome and evidence limits

Approach A is implemented: Supabase remains the authentication/database authority behind server APIs and SSR cookies. Existing uncommitted work was preserved; no reset, checkout, commit, or unrelated data deletion was performed. The development server was left running.

The intended hosted project is `mndgxoalemnwlrwjqpjf`. All six pre-existing migrations were present. The additive user-initialization migration below was applied successfully. Hosted verification used isolated accounts; each account and its cascading application records was deleted after testing. Existing records were not modified by the verification scripts.

## Root causes and corrections

| Finding                                                                                                                                 | Correction/evidence                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Firebase SDK was already absent, but a fake Firebase-shaped compatibility layer returned empty identities and duplicated auth requests. | Removed `firebase/`, alias, provider classes, fake users/tokens and redundant server auth actions. `lib/client-auth.ts` calls Supabase-backed APIs directly.                                                                                                                          |
| Google provider detection always saw an empty provider list.                                                                            | Settings receive providers from verified Supabase identities; Google-only and linked email accounts are distinguished. Actual Google consent remains externally blocked.                                                                                                              |
| Registration treated confirmation-required signup as failure and tried to finish a nonexistent session.                                 | The UI explicitly distinguishes signed-in signup from successful signup awaiting email confirmation.                                                                                                                                                                                  |
| Password reset hid service errors; logout called two flows.                                                                             | Reset errors remain visible; logout performs one checked API request. Rate-limit errors are explicit.                                                                                                                                                                                 |
| Scratchpad wrote only to localStorage despite a working database endpoint.                                                              | Notes load/save through owned attempt APIs, with visible unsaved/saving/failure status and retry. No device-only notes substitute remains.                                                                                                                                            |
| Captions/theme ignored the database preferences table.                                                                                  | Settings and call captions load hosted preferences; caption/theme changes use authenticated APIs. Device identifiers and camera defaults remain device-local because they describe hardware.                                                                                          |
| Voice setup redirected after disconnect even if no interview existed.                                                                   | It now verifies the attempt's persisted interview link before showing success/navigation.                                                                                                                                                                                             |
| Profile/preferences triggers used plain inserts.                                                                                        | Idempotent triggers and missing-record backfill preserve existing fields.                                                                                                                                                                                                             |
| Feedback table was empty.                                                                                                               | Hosted inspection showed one setup attempt and one ended practice attempt with zero candidate turns. The grader intentionally skips empty practice calls. Real-provider and fixture completion tests persisted feedback successfully. No RLS relaxation was needed.                   |
| Live AI was intermittently unavailable.                                                                                                 | OpenAI consistently returned `429 credit_balance_exhausted`; Gemini initially timed out, then successfully generated questions and grading in a fresh real-provider run. Provider outage handling returned 503 and preserved all 20 credits in an isolated no-provider configuration. |

No evidence supported the claim that current hosted tables were all empty: initial metadata showed an Auth user, profile, interview, attempts and credit history. The checked-in URL matched the connected project. Empty feedback was explained above; historical behavior before the audited checkout cannot be reconstructed conclusively.

## Cleanup

Removed the Firebase compatibility files and TypeScript alias, duplicate authentication server actions, unused fake auth parameter types, obsolete Vapi assistant configuration/SDK, dummy interview collections, demo auth bypass environment switches, preview query bypasses, duplicate tech-icon helpers and an unused icon URL export. Removing `@vapi-ai/web` also removed 10 transitive packages. `tailwindcss-animate` was retained because `app/globals.css` actively loads it. Firebase remains only as a selectable interview technology/icon, which is content rather than an integration. Public marketing sample feedback is retained for the sample report.

## Files changed by this correction

Created:

- `lib/client-auth.ts`
- `lib/voice-room.ts` (renamed/refined from `lib/vapi.sdk.ts`)
- `scripts/check-hosted.mjs`
- `scripts/check-gemini-live.mjs`
- `tests/client-auth.test.ts`
- `supabase/migrations/20261127063950_idempotent_user_initialization.sql`
- `docs/supabase-correction-plan.md`
- `docs/supabase-correction-report.md`

Modified:

- `components/AuthForm.tsx`, `components/ForgotPassword.tsx`, `components/ThemeToggle.tsx`
- `components/app/AppShell.tsx`, `components/app/Settings.tsx`, `components/call/CallRoom.tsx`
- `app/(auth)/layout.tsx`, `app/(focus)/layout.tsx`, `app/(focus)/interview/[id]/page.tsx`
- `app/api/auth/[action]/route.ts`
- `agent/src/main.ts` (non-sensitive startup phase diagnostics only; existing worker changes preserved)
- `lib/actions/auth.action.ts`, `lib/demo.ts`, `lib/prefs.ts`, `lib/techIcons.ts`, `lib/utils.ts`
- `types/index.d.ts`, `tests/credits.test.ts`, `tsconfig.json`
- `package.json`, `package-lock.json`, `supabase/config.jsonc`
- `README.md`, `docs/implementation-review.md`

Removed:

- `firebase/auth.ts`, `firebase/client.ts`
- `constants/index.ts`
- `components/ui/card.tsx`, `components/ui/dialog.tsx`, `components/ui/form.tsx`, `components/ui/label.tsx` (unreferenced wrappers)
- `lib/vapi.sdk.ts` (replaced by `lib/voice-room.ts`)

Other modified/untracked files shown by Git predated this correction and were preserved. No Firebase environment entries were present in the current environment templates; none were added.

## Migration and database security

`20261127063950_idempotent_user_initialization.sql` replaces the two private initialization functions with conflict-safe inserts, supports Google's `full_name` metadata, and backfills missing profiles/preferences. Existing profile values are never overwritten. It changes no table visibility, RLS policy, or client mutation grant. The migration was applied hosted and exercised twice in PostgreSQL tests to verify repeat safety and preservation of existing profile fields.

Credit allocation remains exactly 20 once per account, enforced by the signup grant uniqueness/check constraints. Reservations serialize balance decisions; credited interview and feedback writes settle in the same database transaction. Failed holds release or expire. Hosted tests accepted exactly 20 of 21 concurrent reservations, denied client execution of privileged settlement, and verified another user could not read private attempts/profiles. Finalized question sets remain intentionally shared community content; private transcripts and feedback remain owned.

The managed Standard security scan completed on a source-only snapshot with zero reportable findings, supplemented by an independent offline review of the checkout. The snapshot omitted generated files, dependencies, secrets, Git metadata and static assets. This safely avoided the active `.next/dev/lock`; no process or active lock was removed. The snapshot predates the final voice adapter filename/preview cleanup, which the independent reviewer inspected. This is source review plus targeted runtime tests, not a deployed penetration test or guarantee of no vulnerabilities.

Supabase's advisor reported leaked-password protection disabled; enable it in Auth settings. Informational policy warnings on private service-only credit/limiter tables do not justify adding client policies or disabling RLS.

## Verification results

| Check                                      | Result                                                                                                                                             |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing tests before changes              | 16/16 passed                                                                                                                                       |
| Tests after changes                        | 17/17 passed; added auth error/confirmation tests and idempotent migration repair assertions                                                       |
| Typecheck, lint                            | Passed, no final warnings                                                                                                                          |
| Production web build                       | Passed                                                                                                                                             |
| Agent TypeScript build                     | Passed                                                                                                                                             |
| Complete root and agent dependency audits  | Zero vulnerabilities                                                                                                                               |
| HTTP security smoke                        | Passed private reads, cross-origin write rejection, worker authentication, callback and reset page checks                                          |
| Hosted real text AI                        | Passed question creation, completion, grading, feedback and credit settlement via Gemini fallback; OpenAI remained unfunded                        |
| Hosted loopback AI fixture                 | Passed same persistence path with deterministic provider output                                                                                    |
| Concurrent completion                      | Three requests produced one report and one grading charge                                                                                          |
| Scratchpad/preferences                     | Read back after logout/login; directly queried hosted rows                                                                                         |
| Separate Chrome session                    | Login, saved report after refresh, persisted captions, logout and protected settings passed                                                        |
| Negative AI configuration                  | HTTP 503, no interview record, released credit history and full 20-credit balance                                                                  |
| Hosted signup/email delivery               | Blocked: reserved example address rejected, then hosted email-send rate limit; test accounts created/confirmed with admin API for remaining checks |
| Google OAuth                               | Application flow and identity mapping implemented; provider disabled, actual consent/login not verified                                            |
| Session refresh across actual token expiry | Existing SSR refresh preserved and inspected; full expiry-duration test not performed                                                              |
| Confirmation/recovery email links          | Implemented callback/reset paths preserved; fresh delivered-email E2E blocked by SMTP/rate limits                                                  |

Commands: `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`, `npm run agent:build`, `npm audit`, `npm --prefix agent audit`, `npm run check`, `node --env-file=.env scripts/check-hosted.mjs`, `node --env-file=.env scripts/check-hosted.mjs --fixture --browser`, `node --env-file=.env scripts/check-hosted.mjs --expect-ai-unavailable`.

The hosted script is deliberately pinned to this project's hostname. It starts its own server on port 3217, creates isolated accounts, and cleans only those accounts. Fixture mode uses real hosted Supabase but simulated AI responses. The worker fixture sends canonical turns through the authenticated internal callback; it does not establish microphone/media coverage by itself.

## Final live verification

### Additional live voice evidence

`node --env-file=.env scripts/check-hosted.mjs --voice` passed a real LiveKit room and isolated Gemini Live worker. Chrome supplied synthetic microphone audio; candidate and assistant turns reached hosted Supabase. The browser scratchpad saved through the UI, ending the call produced persisted feedback, and voice/grading consumed exactly two additional credits. This is synthetic-audio E2E coverage, not a human microphone/device-quality test. Earlier runs failed because Chrome loops fake audio continuously; explicitly muting after one sample provided a speech boundary and the full workflow passed. Direct Gemini WebSocket and standalone LiveKit SDK greeting probes also passed (`scripts/check-gemini-live.mjs` and its `--sdk` mode). Non-sensitive worker startup phase logs were retained for future diagnosis. Current documentation confirms the configured model/plugin combination: [LiveKit Gemini Live guide](https://docs.livekit.io/agents/models/realtime/gemini/).

The local migration filename was aligned to the exact hosted migration ledger version `20261127063950`; no hosted ledger rewrite was performed. The stricter TypeScript unused-local/parameter check also passed.

An interrupted browser harness briefly left two audit-only accounts. They were inspected by exact ID and creation time, permanently removed, and the harness was corrected to handle pending browser-listener rejections so cleanup continues. No existing account or data was selected for cleanup.

The final Chrome run also changed theme and captions through the settings UI, refreshed the page, and directly confirmed both values in Supabase. An exhausted account was rejected by the application interview-creation endpoint with HTTP 402 and created no interview record.

Final exact hosted counts after cleanup: profiles 1, interviews 1, attempts 2, feedback 0, user_preferences 1, ai_credit_usage 3. Remaining audit accounts: 0. These match the original retained data set. Test feedback was directly verified before its temporary account was deleted; the final zero feedback count is expected cleanup, not a failed persistence test. No original transcript was fabricated or graded as if it contained candidate answers.

Final release checks after dead UI removal: 17/17 tests, typecheck, lint, web production build and agent build passed; complete root and agent audits each found zero vulnerabilities. `git diff --check` passed. The managed scan ID is `d31970ad-27dd-4192-8787-7c20676492f1`; its recorded scope and limitations are described above.

Fresh hosted password-change verification rejected an incorrect current password, accepted the correct one, denied login with the old password and accepted the new password. The Google endpoint returned the explicit unavailable-provider response. A final TypeScript import-reference traversal found four unreachable UI wrappers; reference search confirmed their removal was safe. Their unused `@radix-ui/react-label` dependency was removed; the direct dialog dependency remains necessary for the command menu.

## Required external setup and exact next steps

1. Open Supabase project `mndgxoalemnwlrwjqpjf`. In Authentication → URL Configuration, set Site URL to the final HTTPS app origin. Add `https://YOUR_DOMAIN/auth/callback` and the development `http://localhost:3000/auth/callback` to allowed redirects. Set server `APP_URL` to the same origin in both web and agent environments.
2. In Authentication → Sign In / Providers, enable Email/password and email confirmation. In SMTP Settings, configure a verified sending domain/address, SMTP host, port, username and password from your chosen email provider. Review Auth rate limits; wait for the current email-send window to reset before retesting. Supabase's default email sender has restricted recipients/rates and is unsuitable for public signup. Preserve PKCE confirmation/recovery links and test them in the browser that requested them. [SMTP documentation](https://supabase.com/docs/guides/auth/auth-smtp).
3. In Google Cloud Console → Google Auth Platform, configure Branding, Audience and contact information. If External/Testing, add your intended Google test users. Create a Web application OAuth client under Clients. Add the actual app origins (development and production) as authorized JavaScript origins. Add **`https://mndgxoalemnwlrwjqpjf.supabase.co/auth/v1/callback`** as an Authorized redirect URI. This is the Google-to-Supabase callback; the app callback belongs in Supabase's redirect allowlist.
4. Copy the Google client ID and secret into Supabase Authentication → Sign In / Providers → Google and enable the provider. Keep the secret in Supabase, never a `NEXT_PUBLIC_` variable. Request only basic sign-in scopes; publish/verify the consent configuration when required for public use. [Google provider documentation](https://supabase.com/docs/guides/auth/social-sign-in/auth-google).
5. Enable leaked-password protection in Supabase Auth password/security settings if available on the project plan. Keep RLS and service-only RPC privileges unchanged.
6. Fund/replace the OpenAI API project key to verify OpenAI independently, or retain the working Gemini fallback and check its quota. ChatGPT subscriptions do not supply API balance. Live voice requires a running worker whose `APP_URL`, callback secret, LiveKit credentials and agent name match the web server.
7. Retest fresh email signup → delivered confirmation → sign-in; forgot password → delivered recovery → reset; Google first login → one profile/one grant; returning Google/email login → no duplicates. These provider-dependent tests remain required before production signoff.

Web variables: `APP_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `OPENAI_API_KEY`, optional `OPENAI_TEXT_MODEL`, optional `GEMINI_API_KEY`/`GEMINI_TEXT_MODEL`, `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `AGENT_CALLBACK_SECRET`, optional `LIVEKIT_AGENT_NAME`. At least one working text provider is required. Worker variables are documented in `agent/.env.example`: matching origin/callback/LiveKit values plus `VOICE_AI_PROVIDER` and the selected provider key/model. Only the Supabase URL and publishable key may be public.

No payment gateway was integrated.
