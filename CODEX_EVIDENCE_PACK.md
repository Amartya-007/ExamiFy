# ExamiFy Codex evidence pack

Updated: 2026-11-26

## Project

Fresh Next.js 16.4.6 and TypeScript project at `E:\ExamiFy`. The original project at `D:\Examify-main` was treated as a read-only behavior reference. The UI is not integrated yet; integration waits for the selected PR #2 design commit. The attached requirements are in `docs/examify_backend_spec_prompt.md`.

## Implemented

- Supabase email/password auth, Google OAuth initiation, PKCE recovery callback, profile/preferences updates, password changes, and recent-auth account deletion with session revocation.
- Versioned migrations for profiles, shared question sets, private practice attempts and feedback, RLS, worker fencing/recovery, grading leases, AI quotas, account preferences, interview source, and private scratchpads.
- Dashboard, filtered/sorted interview list, interview builder, search, interview detail, retake, start/complete, feedback, PDF export, and settings APIs.
- OpenAI structured question generation and five-category scoring. Empty candidate transcripts do not receive scores, and concurrent grading retries preserve one report.
- LiveKit room credentials and TypeScript OpenAI Realtime agent, transcript captions/checkpoints/recovery, voice setup, interruption handling, mute/device controls, and scratchpad save support in the browser adapter.
- Same-origin validation for cookie-authenticated writes, Zod validation, private no-store responses, secret-safe logs, scoped service-role mutations, and security headers.
- The requested `nodejs-backend-patterns`, `supabase`, `nextjs-supabase-auth`, and `security-best-practices` skill instructions are present under `.agents/skills/`. The requested Ponytail skill was invoked with `npx skills use`, and its full output was read and followed for this coding task.

## Verification

| Check | Result | Evidence |
|---|---|---|
| Web TypeScript | **PASS** | `npm run typecheck` |
| Unit and PGlite checks | **PASS** | `npm test`: 15 tests cover migration isolation, RLS, worker fencing, retries, five-question validation, empty-call scoring, UI payload mapping, and streak calculation. |
| Production web build | **PASS** | `npm run build` |
| LiveKit worker build | **PASS** | `npm run agent:build` |
| Production dependency audit | **PASS** | `npm audit --omit=dev`: zero vulnerabilities. |
| HTTP smoke | **PASS** | `npm run check`: root, protected reads, cross-origin writes, worker credential, auth callback, and reset page. |
| Local Auth/settings API integration | **PASS** | With the local Docker Supabase values in ignored `.env`, created and deleted a temporary account and verified `/api/auth/me`, preferences update, and current-session lookup. No account was left behind. |
| Voice adapter fixture | **PASS** | `npm run check:voice -- --load-only`: browser fixture loads and adapter bundles; no provider calls made. |
| Local Supabase migrations | **PASS** | Docker-backed local stack applied all three migrations. `supabase migration list` showed all three present in local history. |
| Local database advisors | **PASS with info findings** | `supabase db advisors --level warn` returned no warnings. Info-level run noted unused indexes on an empty local DB and RLS enabled without a policy on private `usage_windows`; that table is in the unexposed `private` schema and is explicitly revoked from client roles. |
| Real OpenAI/LiveKit voice session | **PENDING** | Requires configured provider credentials, a confirmed test account, and microphone permission. |
| Two-user live report privacy check | **PENDING** | PGlite policy tests pass; no two-account live Auth session was provisioned. |
| UI integration and desktop/mobile light/dark comparison | **PENDING** | Waiting for the selected design commit from PR #2. |
| Managed Codex Security scan | **PENDING** | The Codex Security tool was not exposed in this session. The local security-best-practices skill was used for review. |
| Context7 package-doc lookup | **PENDING** | Context7 tools were not exposed in this session. Package versions are pinned in the lockfiles; the installed Next.js route-handler guide was read locally. |

## Transport and account-session notes

- The requirements document describes custom WebSocket endpoints. The implemented voice path uses LiveKit WebRTC rooms and short-lived LiveKit tokens instead; `/api/voice-setup/sessions` returns `sessionId`, `url`, `token`, and `transport: "livekit"`. The browser UI must connect through LiveKit.
- Supabase Auth does not expose a supported per-device session-list API through the installed server client. `/api/settings/sessions` reports the current browser session and states this limitation rather than inventing other sessions.
- No hosted Supabase project was linked or modified. These migration results and `.env` keys apply to the local Docker-backed database only. OpenAI and LiveKit keys remain unconfigured because no credential source was connected.

## Setup status

Environment templates contain placeholders. Do not put keys in this file. No private interview transcript or provider secret is included. The current root page remains a backend placeholder until the UI is ready.
