<div align="center">

# ExamiFy

**Practice job interviews with an AI interviewer. Speak your answers, get scored feedback.**

[![Next.js](https://img.shields.io/badge/Next.js-16.4-000000?style=flat-square&logo=next.js&logoColor=white)](https://nextjs.org/)
[![React](https://img.shields.io/badge/React-19.3-149ECA?style=flat-square&logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Supabase](https://img.shields.io/badge/Supabase-Auth%20%26%20Postgres-3FCF8E?style=flat-square&logo=supabase&logoColor=white)](https://supabase.com/)
[![LiveKit](https://img.shields.io/badge/LiveKit-Agents%201.11-000000?style=flat-square)](https://livekit.io/)
[![Razorpay](https://img.shields.io/badge/Razorpay-Orders%20%26%20Subscriptions-0C2451?style=flat-square)](https://razorpay.com/)

[Features](#features) · [Architecture](#architecture) · [Getting Started](#getting-started) · [Credits & Billing](#credits--billing) · [API Surface](#api-surface) · [Testing](#testing) · [Deployment](#deployment)

</div>

---

## What is ExamiFy?

ExamiFy is an AI-powered mock interview platform. A candidate picks a target role, experience level, interview type, and tech stack. The platform generates tailored questions, then conducts a live voice session where an AI interviewer asks those questions, listens to answers, and handles follow-ups in real time. After the session, every answer is graded against five rubric categories — with score, written feedback, and direct quotes from the transcript — and the full report is available to download as a PDF.

The platform is built for software engineers at every level (student through senior) who want repeatable, structured interview practice without scheduling a human interviewer.

---

## Features

- **Voice interviews** — Real-time WebRTC audio rooms via LiveKit. The AI interviewer asks questions one at a time, handles interruptions, and streams live captions and question-progress events to the browser. Sessions are checkpointed continuously so a network drop does not lose work.
- **AI question generation** — Generates 3–10 role-specific questions per session using OpenAI (`gpt-4.1-mini`) with an automatic Google Gemini fallback (`gemini-3.1-flash-lite`).
- **Scored feedback reports** — Post-session grading across five categories: Communication Skills, Technical Knowledge, Problem Solving, Cultural Fit, and Confidence & Clarity (0–100 each). Every score is backed by a direct quote from the transcript. Reports export to PDF.
- **Voice-guided setup** — Candidates can configure a new interview entirely by voice instead of filling in a form; the AI collects the details and confirms before saving.
- **Credit-based billing** — 20 complimentary credits on sign-up. Additional credits available as one-time packs or via Pro monthly/yearly subscriptions, all processed through Razorpay. Credits are reserved atomically and refunded automatically if a session does not start.
- **Dashboard and history** — Full interview and attempt history, feedback reports, and PDF export from a single dashboard view.
- **Admin console** — User management, account suspension, RBAC role assignments, payment and refund inspection, subscription synchronization, and AI spend monitoring.
- **Auth and security** — Email/password, Google OAuth, and optional TOTP MFA via Supabase Auth. All data access enforced by Postgres RLS and server-side ownership checks.

---

## Architecture

ExamiFy is two independently deployable services sharing a Supabase Postgres database.

```mermaid
flowchart LR
    B[Browser] -->|HTTPS + Cookies| N[Next.js Web App]
    N -->|Session & Ownership Checks| S[Supabase Auth]
    N -->|Privileged RPCs & RLS| P[Postgres]
    S --> P
    N -->|Question Generation & Grading| A[OpenAI / Gemini]
    B <-->|Scoped Room Token| L[LiveKit Cloud]
    L <-->|WebRTC Audio| W[Voice Worker]
    W -->|Signed Callback + Lease| N
    W -->|Realtime Session| A
    N -->|Orders & Subscriptions| R[Razorpay]
    R -->|HMAC-Signed Webhooks| N
    C[Vercel Cron] -->|Daily Reconciliation| N
```

**Web app** (`app/`, `lib/`, `components/`) — Next.js App Router handles all UI, authenticated API routes, AI text operations, billing, and the admin console.

**Voice worker** (`agent/`) — A standalone TypeScript Node.js process built on `@livekit/agents`. It joins the LiveKit room, fetches session details from the web app over an authenticated private callback, conducts the interview, streams captions, checkpoints the transcript, and posts the final result back when the session ends. It never touches Supabase directly.

### Tech Stack

| Layer | Technology |
| :--- | :--- |
| Framework | Next.js `16.4.6` (App Router), React `19.3.1`, TypeScript `5.9` |
| Styling | Tailwind CSS `4`, Radix UI primitives |
| Auth & Database | Supabase Auth, Supabase Postgres with RLS and RPCs (`24` migrations) |
| Voice | LiveKit Cloud, `@livekit/agents` `1.11.0` |
| AI — Voice | OpenAI Realtime (`gpt-realtime`) or Gemini Live (`gemini-3.8-live`) |
| AI — Text | OpenAI `gpt-4.1-mini` with Gemini `gemini-3.1-flash-lite` fallback |
| Payments | Razorpay Orders (credit packs) and Subscriptions (Pro plans) |
| PDF | pdfkit |
| Testing | Node Test Runner + `@electric-sql/pglite`, Playwright |
| Deployment — web | Vercel |
| Deployment — worker | Docker (Node 22 Bookworm), or LiveKit Cloud worker hosting |

---

## Project Structure

```
├── app/                     # Next.js App Router
│   ├── (app)/               # Authenticated candidate routes — dashboard, interview, billing, settings
│   ├── (auth)/              # Sign-in, sign-up, and password recovery
│   ├── (focus)/             # Distraction-free onboarding and live interview rooms
│   ├── (legal)/             # Pricing, terms, privacy, refunds, and contact
│   ├── admin/               # RBAC-protected admin console
│   └── api/                 # REST API routes — auth, interviews, attempts, voice, billing, internal
├── agent/                   # LiveKit voice worker (independent deployment)
│   ├── src/main.ts          # Worker entry point
│   ├── src/voice-policy.ts  # Provider selection and transcript history limits
│   └── Dockerfile           # Production container definition
├── components/              # React UI components — call, reports, billing, admin
├── lib/                     # Server-side domain logic — AI, billing, RBAC, voice, database
├── supabase/
│   ├── baseline/            # Full schema for fresh installs
│   └── migrations/          # Ordered, versioned SQL migrations (do not edit applied files)
├── tests/                   # PGlite database tests — migrations, billing, locking, RBAC
├── scripts/                 # HTTP smoke tests and browser voice E2E scripts
└── docs/                    # Architecture, security, billing, operations, and testing documentation
```

---

## Getting Started

### Prerequisites

| Requirement | Version / Notes |
| :--- | :--- |
| Node.js | `>=22.13.0` (22.x, 24.x, or 26+ all work) |
| npm | `12.0.2` (enforced by `.npmrc`) |
| Supabase project | [supabase.com/dashboard](https://supabase.com/dashboard) — a fresh project for local dev |
| OpenAI API key | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) |
| LiveKit project | [cloud.livekit.io](https://cloud.livekit.io) — URL, API key, and secret |
| Razorpay keys | Test mode keys — optional for local dev, required for billing features |

### 1. Clone and copy environment templates

```powershell
git clone https://github.com/Amartya-007/ExamiFy.git
cd ExamiFy

Copy-Item .env.example .env.local
Copy-Item agent/.env.example agent/.env.local
```

### 2. Configure environment variables

Edit `.env.local` (web app) and `agent/.env.local` (voice worker). The most important variables:

**`.env.local` (web app)**

| Variable | Description |
| :--- | :--- |
| `APP_URL` | `http://localhost:3000` for local development |
| `NEXT_PUBLIC_SUPABASE_URL` | Your Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase anon/publishable key |
| `SUPABASE_SECRET_KEY` | Supabase service role key (server-side only) |
| `OPENAI_API_KEY` | OpenAI API key for question generation and grading |
| `GEMINI_API_KEY` | Google Gemini API key (optional — used as AI fallback) |
| `LIVEKIT_URL` | LiveKit server URL (`wss://…`) |
| `LIVEKIT_API_KEY` | LiveKit API key |
| `LIVEKIT_API_SECRET` | LiveKit API secret |
| `AGENT_CALLBACK_SECRET` | A random secret shared with the voice worker — must match |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Razorpay API credentials |
| `RAZORPAY_WEBHOOK_SECRET` | Razorpay webhook signing secret |
| `CRON_SECRET` | Bearer token for the daily billing reconciliation cron |

**`agent/.env.local` (voice worker)**

| Variable | Description |
| :--- | :--- |
| `APP_URL` | Must match the web app origin exactly |
| `AGENT_CALLBACK_SECRET` | Must match the web app value |
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | Same LiveKit project credentials |
| `OPENAI_API_KEY` | Required for OpenAI Realtime voice |
| `VOICE_AI_PROVIDER` | `openai` (default) or `gemini` for Gemini Live |
| `GEMINI_API_KEY` | Required only if `VOICE_AI_PROVIDER=gemini` |

> See [`docs/operations/ENVIRONMENT_VARIABLES.md`](docs/operations/ENVIRONMENT_VARIABLES.md) for the full reference including optional tuning variables.

#### Supabase Auth setup

In your Supabase project dashboard:
- **Authentication → Sign In / Providers**: enable Email.
- **Authentication → URL Configuration**: set Site URL to `http://localhost:3000` and add `http://localhost:3000/auth/callback` to Redirect URLs.
- For Google OAuth: configure a Web OAuth client in Google Cloud Console and add Supabase's OAuth callback URL as an authorized redirect URI.

### 3. Install dependencies

```powershell
npm ci
npm --prefix agent ci
```

### 4. Apply database migrations

```powershell
npm run db:push
```

This runs `supabase db push --remote` against your linked Supabase project. For a fresh install, the baseline schema in `supabase/baseline/` is applied first. Never apply the baseline over an existing database.

### 5. Run locally

Open two terminals:

```powershell
# Terminal 1 — Next.js web app
npm run dev

# Terminal 2 — LiveKit voice worker
npm run agent:dev
```

Open [http://localhost:3000](http://localhost:3000), create an account, and start a practice interview.

---

## Credits & Billing

Credit balances and prices are defined in [`lib/billing/config.ts`](lib/billing/config.ts).

**Free allowance:** Every new account receives **20 credits** on sign-up.

**Credit costs:**

| Action | Credits |
| :--- | :--- |
| Interview question set (per question) | 2 |
| 5-question interview (typical) | 10 |
| Voice session | 1 |
| AI grading | 1 |
| Voice setup / mic check | Free |

Credits are reserved when a session opens. If the AI interviewer never speaks, the reservation is released automatically.

**One-time credit packs (Razorpay Orders):**

| Pack | Credits | INR | USD |
| :--- | :--- | :--- | :--- |
| Try one | 10 | ₹1 | $0.05 |
| Starter | 120 | ₹99 | $1.50 |
| Plus | 350 | ₹249 | $3.50 |

**Subscription plans (Razorpay Subscriptions):**

| Plan | Credits | INR | USD |
| :--- | :--- | :--- | :--- |
| Pro Monthly | 600 / month | ₹449 / mo | $5 / mo |
| Pro Yearly | 7,200 / year | ₹4,499 / yr | $50 / yr |

To enable subscriptions locally, create matching plans in the Razorpay Dashboard (*Subscriptions → Plans*) and set `RAZORPAY_PLAN_PRO_MONTH` and `RAZORPAY_PLAN_PRO_YEAR` in `.env.local`.

Currency is detected automatically from the user's timezone (IST → INR, everything else → USD). USD plans require Razorpay International Payments to be enabled on your account.

---

## API Surface

| Domain | Endpoints |
| :--- | :--- |
| **Auth** | `POST /api/auth/(signup\|signin\|google\|forgot\|password\|signout)`, `GET /api/auth/me`, MFA routes |
| **Interviews** | `GET\|POST /api/interviews`, `GET /api/interviews/:id`, `POST …/(start\|complete\|retake)`, feedback, PDF export |
| **Attempts** | `GET /api/attempts`, `GET\|PATCH\|POST /api/attempts/:id` — supports `?recover=1` for stale room reconciliation |
| **Voice** | `POST /api/voice` (practice token), `POST /api/voice-setup/sessions` (setup token) |
| **Worker callback** | `POST /api/internal/voice/:id` — authenticated by `AGENT_CALLBACK_SECRET` and per-worker lease |
| **Billing** | `GET /api/credits`, `/api/billing/(checkout\|verify\|webhook\|reconcile\|cancel\|receipts\|…)` |
| **Dashboard & Search** | `GET /api/dashboard`, `GET /api/search?q=…`, `GET\|PATCH /api/settings/…`, `GET\|PATCH\|DELETE /api/profile` |
| **Admin** | `/api/admin/(users\|payments\|roles\|plans\|ai\|reconcile)` — RBAC-enforced |
| **Health** | `GET /api/health/ready` |

---

## Testing

ExamiFy ships with isolated database tests (PGlite — no hosted Supabase required), HTTP smoke tests, and Playwright browser checks.

```powershell
# Type checking and linting
npm run typecheck
npm run lint

# Database and unit tests (runs in-process against PGlite)
npm test

# Production builds
npm run build
npm run agent:build

# Local HTTP smoke test (auth, CORS, worker endpoint, routes)
npm run check

# Browser E2E — voice setup, practice call, captions, session recovery
npm run check:voice
```

For concurrency tests against a real Postgres instance, hosted migration drift checks, and staging acceptance criteria, see [`docs/testing/TESTING.md`](docs/testing/TESTING.md).

---

## Deployment

The web app and voice worker are deployed and versioned independently. They must always be deployed as a matching pair — older workers lack required fields on the callback handshake.

**Web app — Vercel**

Push to your connected branch. The `vercel.json` config handles the Next.js preset and schedules the daily Razorpay reconciliation cron at 02:30 UTC.

**Voice worker — Docker**

```powershell
docker build -t examify-agent ./agent
docker run --env-file agent/.env agent examify-agent
```

Or deploy the container to any host that can reach your LiveKit server and your web app's `APP_URL`. LiveKit Cloud worker hosting is also supported.

**Database migrations**

```powershell
npm run db:push          # Apply pending migrations to the linked project
npm run db:migrations    # List applied vs available migrations
npm run db:check-hosted  # Detect drift between applied and source migrations
```

Before any production migration, back up the database and review the [Deployment & Migration Gates](docs/operations/DEPLOYMENT.md). Never edit or remove applied migration files.

### Production readiness documentation

| Topic | Document |
| :--- | :--- |
| System architecture | [`docs/architecture/SYSTEM_ARCHITECTURE.md`](docs/architecture/SYSTEM_ARCHITECTURE.md) |
| Database architecture | [`docs/architecture/DATABASE_ARCHITECTURE.md`](docs/architecture/DATABASE_ARCHITECTURE.md) |
| AI architecture | [`docs/architecture/AI_ARCHITECTURE.md`](docs/architecture/AI_ARCHITECTURE.md) |
| Billing architecture | [`docs/billing/BILLING_ARCHITECTURE.md`](docs/billing/BILLING_ARCHITECTURE.md) |
| Environment variables | [`docs/operations/ENVIRONMENT_VARIABLES.md`](docs/operations/ENVIRONMENT_VARIABLES.md) |
| Deployment & migration gates | [`docs/operations/DEPLOYMENT.md`](docs/operations/DEPLOYMENT.md) |
| Security & threat model | [`docs/security/SECURITY.md`](docs/security/SECURITY.md) |
| Backup & restore | [`docs/operations/BACKUP_AND_RESTORE.md`](docs/operations/BACKUP_AND_RESTORE.md) |
| Monitoring & rollback | [`docs/operations/MONITORING.md`](docs/operations/MONITORING.md) · [`docs/operations/ROLLBACK.md`](docs/operations/ROLLBACK.md) |
| Testing guide | [`docs/testing/TESTING.md`](docs/testing/TESTING.md) |
| Billing operations | [`docs/billing-operations.md`](docs/billing-operations.md) |
| Staff onboarding & RBAC | [`docs/admin-access.md`](docs/admin-access.md) |
| Release readiness tracker | [`docs/production-readiness/TRACKER.md`](docs/production-readiness/TRACKER.md) |

---

## Available Scripts

| Script | Description |
| :--- | :--- |
| `npm run dev` | Start Next.js development server |
| `npm run build` | Production web build |
| `npm start` | Start production web server |
| `npm run typecheck` | TypeScript type check (web) |
| `npm test` | Run database unit tests via PGlite |
| `npm run lint` | ESLint |
| `npm run format` | Prettier write |
| `npm run format:check` | Prettier check (CI) |
| `npm run agent:dev` | Build and run voice worker in dev mode |
| `npm run agent:build` | Compile voice worker TypeScript |
| `npm run db:push` | Apply pending migrations to linked Supabase project |
| `npm run db:migrations` | List applied vs available migrations |
| `npm run db:check-hosted` | Detect migration drift on hosted project |
| `npm run check` | Local HTTP smoke test |
| `npm run check:voice` | Browser voice E2E test |
