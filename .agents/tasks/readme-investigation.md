# Examify — README Investigation Report

## Summary

**What is Examify?**
Examify is an AI-powered interview practice platform. Candidates configure a mock job interview (role, level, type, tech stack, question count), receive AI-generated questions, and then conduct the interview via real-time voice with an AI interviewer. After the session the platform scores the transcript across five rubric categories and returns written feedback. It is built for job-seekers at any level (Student through Senior) who want structured, repeatable interview practice.

**Who is it for?**
Job seekers preparing for technical, behavioral, or mixed software-engineering interviews.

**Core features:**
1. **Interview creation** — text form or voice-guided setup (role, level, tech stack, 3–10 questions)
2. **Voice interviews** — real-time audio session via LiveKit; the AI interviewer asks questions one at a time, handles interruptions, and delivers live captions and question-progress events
3. **AI grading** — post-session transcript scoring across Communication Skills, Technical Knowledge, Problem Solving, Cultural Fit, and Confidence & Clarity (0–100 each, mean = total score)
4. **Credits and billing** — 20 free signup credits; pay-as-you-go packs and Pro monthly/yearly subscriptions via Razorpay; 2 credits per question set, 1 credit per voice session, 1 credit per grading
5. **Dashboard and history** — interview list, attempt history, feedback reports, PDF export
6. **Admin panel** — user management, role-based access control (RBAC), AI spend monitoring, billing reconciliation, payment oversight
7. **Auth** — email/password + Google OAuth via Supabase Auth; optional TOTP MFA; session management
8. **Settings** — profile, preferences, password, MFA setup, data export, account deletion

---

## Evidence

### 1. Package manifests

**`package.json` (root)**
- `name`: `examify`, `version`: `0.1.0`
- Node ≥ 22.13.0 required; npm 12.0.2 pinned
- **Framework:** Next.js 16.4.6, React 19.3.1
- **Database/Auth:** `@supabase/supabase-js` 2.119.2, `@supabase/ssr` 0.12.7
- **Payments:** `razorpay` ^2.9.8
- **AI (text):** `openai` 7.65.0 (also raw Gemini REST calls)
- **Voice transport:** `livekit-client` 2.25.0, `livekit-server-sdk` 2.20.1, `@livekit/protocol` 1.55.0
- **UI:** Radix UI primitives, Tailwind CSS 4, `lucide-react`, `cmdk`, `sonner`, `react-hook-form`, `zod`
- **PDF:** `pdfkit`
- **Testing:** `@electric-sql/pglite` (in-process Postgres for unit tests), `playwright-core`

**`agent/package.json`**
- `name`: `@examify/agent`
- **Runtime:** Node.js (ESM, compiled TypeScript)
- **LiveKit:** `@livekit/agents` 1.11.0, `@livekit/agents-plugin-openai` 1.11.0, `@livekit/agents-plugin-google` 1.11.0, `@livekit/rtc-node` 1.2.3
- **Validation:** `zod` 4.6.7

### 2. Folder structure (root)

```
app/            Next.js App Router — pages, API routes, auth callback
agent/          Standalone TypeScript LiveKit voice worker
  src/main.ts   Agent entry point
  src/voice-policy.ts  Provider selection and history trimming
  Dockerfile    Multi-stage Docker build for production worker
components/     React components (ui, billing, call, dashboard, admin, marketing, report…)
lib/            Server-side domain logic (AI, billing, auth, DB, voice, RBAC, etc.)
  billing/      config, settle, refunds, reconcile, receipt-pdf, webhook-body, …
supabase/
  migrations/   24 ordered SQL migration files
  baseline/     Full schema for fresh installs
constants/      Shared literals
types/          TypeScript type declarations
public/         Static assets
scripts/        Local HTTP + browser verification scripts
tests/          PGlite database tests (migration, seed, restore, locking)
docs/           Architecture, operations, billing, security, testing docs
.env.example    Web environment template
agent/.env.example  Worker environment template
vercel.json     Vercel deploy config + daily reconciliation cron (02:30 UTC)
```

### 3. App router pages (app/)

Route groups and pages found under `app/`:

| Group / path | Purpose |
|---|---|
| `(auth)/sign-in`, `sign-up`, `forgot-password` | Auth screens |
| `(focus)/interview/[id]`, `interview/voice` | Interview flow and voice call UI |
| `(focus)/onboarding` | First-time profile setup |
| `(app)/dashboard` | Main dashboard |
| `(app)/interview/[id]` | Interview detail / feedback |
| `(app)/settings` | Account settings |
| `(app)/billing`, `billing/receipts/[id]` | Billing and receipt pages |
| `(legal)/pricing`, `privacy`, `terms`, `refunds`, `contact` | Public pages |
| `admin/users`, `payments`, `plans`, `roles` | Admin panel |
| `auth/callback`, `auth/mfa`, `auth/reset`, `auth/accept-invite` | Auth callbacks |
| `account-restricted` | Suspended account landing |

API routes under `app/api/`:
- **Auth:** `[action]` (signup/signin/google/forgot/password/signout), `me`, `mfa`
- **Interviews:** CRUD + `start`, `complete`, `retake`, feedback, PDF export
- **Attempts:** list + `[id]` (patch, transcript, report, scratchpad; `?recover=1`)
- **Voice:** `/api/voice`, `/api/voice-setup/sessions` — creates LiveKit room + token
- **Internal:** `/api/internal/voice/:id` — private worker callback
- **Billing:** checkout, verify, webhook, subscription(s), ledger, receipts, reconcile, balance, consume, payments
- **Credits:** `GET /api/credits`
- **Dashboard, search, settings, profile**
- **Admin:** overview, users, payments, roles, ai, reconcile
- **Health:** `/api/health/ready`

### 4. AI subsystem (`lib/ai.ts`, `lib/interviews.ts`, `lib/ai-spend.ts`)

- **Text operations** (`lib/ai.ts`): `generateQuestions` and `scoreTranscript` share a `structured()` helper that:
  - Checks admission against `AI_POLICY_JSON` (provider limits, hourly rate windows, credit reserves)
  - Calls OpenAI Responses API (`openai` SDK, structured output with Zod schema) or Gemini REST (`generativelanguage.googleapis.com`) as configured fallback
  - Validates JSON output including a contiguous evidence quote from the transcript
  - Records provider usage; settles the credit hold on success or releases on failure
- **Grading rubric** (from `lib/interviews.ts`): Communication Skills, Technical Knowledge, Problem Solving, Cultural Fit, Confidence and Clarity — each 0–100; total = rounded arithmetic mean
- **Safety**: Prompt injection regex (`disallowed`) rejects outputs containing specific manipulation patterns

**AI policy** (`AI_POLICY_JSON` env var): production AI requires an explicit approved policy; blank disables all AI. Local dev has `lib/ai-policy.local.json`.

**Provider fallback**: OpenAI primary → Gemini text fallback if `config.fallback` is set. For voice, the worker picks one provider at startup; no mid-call switch.

### 5. Voice worker (`agent/src/main.ts`)

The worker is a **separate Node.js process** deployed independently of the web app.

**What it does:**
1. Connects to a LiveKit room named `examify-<uuid>`
2. Opens a **private authenticated callback** to the web app (`/api/internal/voice/:id`) using `AGENT_CALLBACK_SECRET` to retrieve session details (mode, questions, transcript, credit limits)
3. Runs either:
   - **Setup mode**: collects interview parameters via voice (role, level, type, tech stack, count), presents a `saveInterview` tool the model calls after confirming with the candidate, then POSTs the spec back to the web app
   - **Practice mode**: conducts the interview, asking questions in order, allowing interruptions
4. Streams live captions (`examify.caption` topic) and question progress (`examify.progress` topic) to the browser via LiveKit data channels
5. **Checkpoints** transcript incrementally (retries twice with jitter on failure)
6. On shutdown: sends final transcript + token usage, requests grading if practice session had user responses
7. **Timeout**: 30 minutes from attempt creation; also limits 2,048 turns, 32,000 chars/turn, ~3.9 MB serialized transcript

**Voice AI providers:**
- **OpenAI Realtime** (default): `gpt-realtime` model with server-VAD turn detection, transcription via `gpt-4o-mini-transcribe`
- **Gemini Live**: set `VOICE_AI_PROVIDER=gemini`; uses `@livekit/agents-plugin-google`

**Worker ↔ web relationship:** The worker is a separate deployment but talks exclusively to the web app via private HTTP callbacks. It never touches Supabase directly.

**Deployment:** `agent/Dockerfile` — multi-stage Node 22 Bookworm build. Run separately from the Next.js web app. Can be run locally with `npm run agent:dev` (builds then runs `dist/main.js dev`).

### 6. Database schema (Supabase Postgres, 24 migrations)

Key tables (from migration files and schema):

| Table | Purpose |
|---|---|
| `public.profiles` | User profile (name, photo, target role, level, tech stack, onboarded flag) |
| `public.preferences` | Per-user app preferences |
| `public.interviews` | Interview configurations (role, level, type, tech stack, questions array) |
| `public.attempts` | Voice session attempts (links interview, owner, transcript, outcome) |
| `public.feedback` | AI grading results (rubric scores, comments, total score) |
| `public.ai_credits` / credit ledger | Credit holds, usage, grants, settlement |
| `public.payments` | Razorpay payment records |
| `public.refunds` | Refund records |
| `public.webhook_events` | Incoming Razorpay webhook claim and state |
| `public.billing_job_runs` | Reconciliation job tracking |
| `public.receipt_snapshots` | Immutable payment receipt facts |
| `private.*` | Internal RPCs, rate windows, AI spend, RBAC, voice worker leases |

Security model: RLS on all public tables; ownership-based access; privileged writes via `SECURITY DEFINER` RPCs; service role key never exposed to browser.

Migration sequence (in order, source `supabase/migrations/`):
1. `20261126114350` — core schema: profiles, interviews, attempts, feedback, voice workers
2. `20261126123826` — preferences and settings
3. `20261126124933` — interview scratchpad
4. `20261126173940` — AI credits
5. `20261126174938` — credit views
6. `20261126182351` — atomic voice setup
7. `20261127063950` — idempotent user initialization
8. `20261128090000` — billing and admin
9–16. Billing hardening, receipt snapshots, retention, admin management, payment definer, credit/access hardening, checkout fencing, settlement retention
17. `20261130090234` — subscription authorization payment
18. `20261130120000` — admin user controls
19. `20261130130000` — centralized RBAC
20. `20261213010000` — billing delivery leases
21. `20261213020000` — AI spend (provider admission gate)
22. `20261213063126` — MFA assurance (AAL2 policy on 6 tables)
23. `20261213090000` — voice credit window

### 7. Billing (`lib/billing/config.ts`)

**Credit model:**
- 20 credits on signup (free)
- 2 credits per interview question set
- A 5-question interview = 10 credits
- Voice session = 1 credit; grading = 1 credit
- Hourly rate limit applies

**Credit packs (one-time, Razorpay Orders):**

| Pack | Credits | INR | USD |
|---|---|---|---|
| Try one | 10 | ₹1 | $0.05 |
| Starter ⭐ | 120 | ₹99 | $1.50 |
| Plus | 350 | ₹249 | $3.50 |

**Subscription plans (Razorpay Subscriptions):**

| Plan | Credits/period | INR | USD |
|---|---|---|---|
| Pro monthly ⭐ | 600/month | ₹449/mo | $5/mo |
| Pro yearly | 7,200/year | ₹4,499/yr | $50/yr |

USD plans require Razorpay International Payments (optional). Default currency detection uses timezone (IST → INR, else USD).

### 8. Environment variables

**Web app (`.env.example`):**

| Variable | Required for | Notes |
|---|---|---|
| `APP_URL` | Web + voice | Canonical origin, e.g. `http://localhost:3000` |
| `NEXT_PUBLIC_SITE_URL` | Production | Shown on receipts |
| `NEXT_PUBLIC_BILLING_SUPPORT_EMAIL` | Production | Public support email |
| `NEXT_PUBLIC_SUPABASE_URL` | Web | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Web | Supabase anon/publishable key |
| `SUPABASE_SECRET_KEY` | Web | Supabase service role key (server only) |
| `OPENAI_API_KEY` | AI text + grading | OpenAI API key |
| `OPENAI_TEXT_MODEL` | Optional | Default `gpt-4.1-mini` |
| `GEMINI_API_KEY` | AI fallback | Optional Gemini text fallback |
| `GEMINI_TEXT_MODEL` | Optional | Default `gemini-3.1-flash-lite` |
| `AI_POLICY_JSON` | Production AI | Blank disables all AI production requests |
| `LIVEKIT_URL` | Voice | LiveKit server URL |
| `LIVEKIT_API_KEY` | Voice | LiveKit API key |
| `LIVEKIT_API_SECRET` | Voice | LiveKit API secret |
| `LIVEKIT_AGENT_NAME` | Optional | Default `examify-interviewer` |
| `AGENT_CALLBACK_SECRET` | Voice | Shared secret — must match worker |
| `RAZORPAY_KEY_ID` | Billing | Server Razorpay key |
| `NEXT_PUBLIC_RAZORPAY_KEY_ID` | Billing | Same key, public (for checkout) |
| `RAZORPAY_KEY_SECRET` | Billing | Server Razorpay secret |
| `RAZORPAY_WEBHOOK_SECRET` | Billing | Webhook signing secret |
| `RAZORPAY_PLAN_PRO_MONTH` | Billing | Razorpay Plan ID for monthly Pro |
| `RAZORPAY_PLAN_PRO_YEAR` | Billing | Razorpay Plan ID for yearly Pro |
| `CRON_SECRET` | Billing cron | Bearer token for `/api/billing/reconcile` |
| `CSP_ENFORCE` | Security | Set `false` during rehearsal, `true` after |
| `CHECKOUT_PAUSED` | Release control | `true` to hold checkout during rollout |

**Worker (`agent/.env.example`):**

| Variable | Notes |
|---|---|
| `APP_URL` | Must match web app origin |
| `AGENT_CALLBACK_SECRET` | Must match web app value |
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | LiveKit credentials |
| `OPENAI_API_KEY` | Required for OpenAI Realtime |
| `OPENAI_REALTIME_MODEL` | Default `gpt-realtime` |
| `VOICE_AI_PROVIDER` | `openai` (default) or `gemini` |
| `GEMINI_API_KEY` | Required for Gemini Live |
| `GEMINI_REALTIME_MODEL` | Default `gemini-3.8-live` |

### 9. npm scripts

**Root (`package.json`):**

| Script | Purpose |
|---|---|
| `npm run dev` | Start Next.js dev server |
| `npm run build` | Production web build |
| `npm start` | Start production web server |
| `npm run typecheck` | `next typegen` + `tsc --noEmit` |
| `npm test` | Run database unit tests (PGlite) via `tsx` |
| `npm run lint` | ESLint |
| `npm run format` | Prettier write |
| `npm run format:check` | Prettier check |
| `npm run agent:dev` | Build + run worker in dev mode |
| `npm run agent:build` | Build worker TypeScript |
| `npm run db:push` | `supabase db push --remote` |
| `npm run db:migrations` | `supabase migration list --remote` |
| `npm run db:check-hosted` | Compare applied vs source migrations |
| `npm run check` | Local HTTP smoke test (auth, CORS, worker endpoint, routes) |
| `npm run check:voice` | Browser voice flow test (auth, setup, practice, reconnect, scoring) |

**Worker (`agent/package.json`):**

| Script | Purpose |
|---|---|
| `npm run dev` | Build + run worker with `.env.local` |
| `npm run build` | TypeScript compile to `dist/` |
| `npm start` | Run compiled worker (`node dist/main.js start`) |

### 10. Deployment notes

- **Web app**: Deploys to Vercel (Next.js preset; `vercel.json` configures install command and daily cron)
- **Voice worker**: Deploys separately as a Docker container (`agent/Dockerfile`, Node 22 Bookworm slim, multi-stage)
- **Database**: Hosted Supabase project; migrations applied via `npm run db:push`; never load baseline over existing data
- **Domain**: `examify.site` (referenced in deployment docs); apex + www in GoDaddy DNS pointing to Vercel
- **Cron**: Razorpay billing reconciliation runs daily at 02:30 UTC via Vercel Cron → `GET /api/billing/reconcile`
- **Release gates**: 102 tracked production-readiness requirements in `docs/production-readiness/TRACKER.md`; release assessment in `docs/production-readiness/FINAL_REPORT.md`
- **Worker–web compatibility**: Worker and web must be deployed as a matching pair; older workers lack required fields on the `open` callback

### 11. Tech stack summary

| Layer | Technology |
|---|---|
| Frontend framework | Next.js 16.4.6 (App Router), React 19.3.1 |
| Styling | Tailwind CSS 4, Radix UI, shadcn/ui pattern |
| Auth | Supabase Auth (email, Google OAuth, TOTP MFA) |
| Database | Supabase Postgres (RLS, RPCs, row-level security) |
| AI — text | OpenAI (`gpt-4.1-mini` default) + Gemini fallback (`gemini-3.1-flash-lite`) |
| AI — voice | OpenAI Realtime (`gpt-realtime`) or Gemini Live (`gemini-3.8-live`) |
| Voice transport | LiveKit Cloud (WebRTC rooms, data channels) |
| Voice worker | Node.js + `@livekit/agents` 1.11.0, TypeScript ESM |
| Payments | Razorpay (Orders for packs, Subscriptions for plans) |
| PDF | pdfkit |
| Validation | Zod 4 |
| Testing | PGlite (SQL), Playwright (browser/HTTP smoke) |
| Deployment — web | Vercel |
| Deployment — worker | Docker (Node 22 Bookworm) |
| Language | TypeScript 5.9 throughout |

### 12. Local setup procedure (from README.md + env examples)

```powershell
# 1. Prerequisites
# Node >=22.13.0, npm 12.0.2
# Supabase project, OpenAI API key, LiveKit Cloud project

# 2. Copy env templates
Copy-Item .env.example .env.local
Copy-Item agent\.env.example agent\.env.local
# Edit both files: set APP_URL, Supabase keys, OpenAI key, LiveKit URL/key/secret
# Set AGENT_CALLBACK_SECRET to the same random string in both files

# 3. Install dependencies
npm ci
npm --prefix agent ci

# 4. Apply database migrations
npm run db:push

# 5. Start web app
npm run dev

# 6. Start voice worker (separate terminal)
npm run agent:dev
```

---

## Conclusions and Recommendations for the README

### What the existing README does well
The existing `README.md` is functionally complete and accurate. It covers setup, API routes, structure, billing, checks, and production readiness with links to relevant docs. It was clearly written by or for an engineering team.

### What a professional public README should add or change

1. **Lead with a one-paragraph product description** — the current README leads with a bare tech list. A new reader should understand what Examify does in the first three sentences before seeing any tech.

2. **Add a feature highlights section** — a short bulleted list of the user-visible capabilities (voice interviews, AI grading, credit system, etc.) before diving into setup.

3. **Separate "quick start for developers" from "production deployment"** — the current README mixes first-time local dev steps with production gate checklists. Split these clearly.

4. **Add a tech stack table** — a concise summary table (as compiled above) makes the stack immediately scannable.

5. **Environment variables section is buried** — the current README points to `docs/operations/ENVIRONMENT_VARIABLES.md`. For a README, a condensed two-column table of the most important variables (web + worker) with a link to the full doc is more practical.

6. **Worker section needs a dedicated subsection** — what the agent does and how it relates to the web app should be a named section, not scattered across the structure block.

7. **The billing section is well-covered** — keep it, but tighten the prose.

8. **Credits model** — the pricing table from `lib/billing/config.ts` should appear in the README (it doesn't currently). Readers want to know what costs what before setting up.

9. **Remove or demote internal production-readiness content** — references to 102 requirements, tracker documents, and evidence packs are relevant to the team but add noise for a developer reading the README for the first time. Move them under a collapsible "Production readiness" section or link only.

10. **Screenshots or demo link** — not present, worth adding if a hosted demo exists (`examify-omil.vercel.app` appears in `lib/billing/config.ts`).

### No fixes needed to the codebase
This was a read-only investigation. No code issues were found that would block writing a professional README. All information needed to write one is in the files listed above.
