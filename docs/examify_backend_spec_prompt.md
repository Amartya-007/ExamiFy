# ExamiFy — Backend Engineering Prompt & Exact API Specification

Use this specification as a complete prompt to build the backend for **ExamiFy** (`https://karma-tic.github.io/Examify/`), an AI-powered voice mock-interview and feedback platform. Every route, UI element, and API contract below is mapped 1-to-1 to what is rendered in the frontend.

---

## 1. Product Overview & Architecture Prompt

Build a production backend (REST API + WebSocket/WebRTC signaling for live voice sessions) that powers **ExamiFy**. The application allows users to:

1. Sign up or sign in (email/password or Google OAuth).
2. View a personalized dashboard with quick-start presets, pending/completed interviews, progress trends, day streaks, and a 5-axis skill map.
3. Create custom mock interviews either via a structured form or via a live conversational **Voice Setup** call.
4. Run live voice mock interviews with real-time transcription, audio waveforms, and a scratchpad.
5. Receive structured AI-generated feedback reports featuring an overall score (0–100), a 5-axis skill breakdown (`Communication`, `Technical`, `Problem solving`, `Role fit`, `Confidence`), actionable "Work on next" advice, a turn-by-turn transcript, and PDF export.
6. Manage profile details, target role, tech stack, preferences (`Live captions`, `Light`/`Dark`/`System` theme), and account security.

---

## 2. Frontend Routes, Visible UI Elements & Data Requirements

| Route                       | Purpose                  | Visible UI Elements                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Backend Data / Action Needed                                                                                                                                                        |
| :-------------------------- | :----------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                         | Public Landing Page      | Hero CTA, `#demo` auto-playing sample session (transcript + 5-skill report), `#how` 3-step cards, `#report` sample radar chart, `#faq` accordions, theme toggle                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Static/public demo payload (optional `GET /api/demo-session` if served dynamically)                                                                                                 |
| `/sign-in/`                 | User Login               | Email input, password input + visibility toggle, **Continue with Google** button, inline validation (`"Enter your email."`, `"Enter your password."`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `POST /api/auth/signin`, `POST /api/auth/google`                                                                                                                                    |
| `/sign-up/`                 | User Registration        | Name input (min 2 chars), email, password (min 8 chars) + visibility toggle, **Continue with Google**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `POST /api/auth/signup`, `POST /api/auth/google`                                                                                                                                    |
| `/dashboard/`               | Main Workspace           | Greeting (`Good afternoon, <Name>`), role subtitle (`Preparing for <Role> roles.`), **Start a mock interview** (**Quick start** preset, **Custom interview**, **Set up by voice**, pending interview banner e.g. `Not taken yet: Product Designer, 2 questions`), **Your interviews and reports** (filter pills: `All`, `Technical`, `Behavioral`, `Mixed` with counts; sort dropdown: `Most recent`, `Highest score`, etc.; List/Grid toggle; cards with title, focus, level, score or `New` badge, Retake & View report links), **Your progress** (average score, sparkline array, `Completed` count, `Day streak`), **Skill map** (5 horizontal bars + `"Focus on <skill> next."`), Sidebar **Recent reports** (title + score) & `Ctrl+K` Command Palette | `GET /api/dashboard`, `GET /api/interviews`, `GET /api/search`                                                                                                                      |
| `/interview/`               | Custom Interview Builder | Mode toggle (`Build with a form` vs `Set up by voice`), Role text input, Level pills (`Student`, `Junior`, `Mid`, `Senior`), Question count pills (`3`, `5`, `7`, `10` with dynamic duration estimate e.g. `~13 min`, `~18 min`), Focus cards (`Technical`, `Behavioral`, `Mixed`), Tech stack multi-select grid (max 8, custom `+ Add`)                                                                                                                                                                                                                                                                                                                                                                                                                     | `POST /api/interviews` (returns created `interviewId` to launch `/interview/[id]/`)                                                                                                 |
| `/interview/voice/`         | Voice Setup Call         | Mic/Camera/Speaker selectors, **Test speaker**, **Start setup call** -> Live view (`• Live`, `00:00` timer, Transcript/Scratchpad drawer, **End** -> `End setup?` modal)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `POST /api/voice-setup/sessions`, `WS /ws/voice-setup/:sessionId` (creates interview brief on completion)                                                                           |
| `/interview/[id]/`          | Live Interview / Retake  | Live AI interviewer audio/waveform, real-time candidate speech-to-text, question progress indicator (`1 / 5`), scratchpad, **End** button                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `POST /api/interviews/:id/start`, `WS /ws/interviews/:id/live`, `POST /api/interviews/:id/complete`                                                                                 |
| `/interview/[id]/feedback/` | Report & Transcript      | Breadcrumb `← Dashboard`, header (role, level, timestamp, **Export PDF**, **Retake**), `Overview` & `Transcript <count>` tabs, Hero score gauge (`78`, `Strong · out of 100`), **"Work on next"** callout (`Technical 74/100`), **Skill by skill** bars, **Shape of your answers** 5-axis radar chart, actionable feedback text, alternating chat-bubble transcript                                                                                                                                                                                                                                                                                                                                                                                          | `GET /api/interviews/:id/feedback`, `POST /api/interviews/:id/retake`, `GET /api/interviews/:id/feedback/export`                                                                    |
| `/settings/`                | Account Settings         | `Profile` tab (avatar upload, disabled email, target role, comma-separated tech stack, level pills, **Save changes**), `Preferences` tab (`Live captions` toggle, `Appearance` theme), `Security` tab (password change, active sessions, delete account)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `GET /api/settings`, `PATCH /api/settings/profile`, `PATCH /api/settings/preferences`, `PATCH /api/settings/password`, `GET /api/settings/sessions`, `DELETE /api/settings/account` |

---

## 3. Exact API Specification

All authenticated endpoints require `Authorization: Bearer <accessToken>` (or an `HttpOnly` session cookie). Standard error format:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Use at least 8 characters.",
    "field": "password"
  }
}
```

### 3.1 Authentication

#### `POST /api/auth/signup`

- **UI Trigger:** Sign-up form submit on `/sign-up/`.
- **Validation:** `name.trim().length >= 2`, valid `email`, `password.length >= 8`.
- **Request:**
  ```json
  {
    "name": "Aarav Mehta",
    "email": "aarav@example.com",
    "password": "securePassword123"
  }
  ```
- **Response (`201 Created`):**
  ```json
  {
    "user": {
      "id": "usr_01",
      "name": "Aarav Mehta",
      "email": "aarav@example.com",
      "avatarUrl": null,
      "targetRole": "Frontend Developer",
      "level": "Junior",
      "techStack": ["React", "TypeScript", "Next.js"]
    },
    "accessToken": "eyJhbGci..."
  }
  ```

#### `POST /api/auth/signin`

- **UI Trigger:** Sign-in form submit on `/sign-in/`.
- **Request:** `{ "email": "aarav@example.com", "password": "securePassword123" }`
- **Response (`200 OK`):** Same shape as `/api/auth/signup`.

#### `POST /api/auth/google`

- **UI Trigger:** **Continue with Google** button on `/sign-in/` or `/sign-up/`.
- **Request:** `{ "idToken": "<google_oauth_id_token>" }`
- **Response (`200 OK`):** Same shape as `/api/auth/signup`.

#### `POST /api/auth/signout`

- **UI Trigger:** **Sign out** in sidebar user popover.
- **Response (`204 No Content`)**

#### `GET /api/auth/me`

- **UI Trigger:** App shell hydration (sidebar user menu, greeting, theme).
- **Response (`200 OK`):** Returns `user` object + `preferences: { "liveCaptions": true, "theme": "dark" | "light" | "system" }`.

---

### 3.2 Dashboard, Progress & Command Palette

#### `GET /api/dashboard`

- **UI Trigger:** Initial load of `/dashboard/` and sidebar `Recent reports`.
- **Response (`200 OK`):**
  ```json
  {
    "greetingContext": {
      "firstName": "Aarav",
      "targetRole": "Frontend Developer"
    },
    "quickStart": {
      "role": "Frontend Developer",
      "level": "Junior",
      "techStack": ["React", "TypeScript", "Next.js"],
      "questionCount": 5,
      "estimatedMinutes": 13,
      "focus": "Technical"
    },
    "pendingInterview": {
      "id": "i5",
      "role": "Product Designer",
      "questionCount": 2,
      "status": "not_started"
    },
    "progress": {
      "averageScore": 67,
      "completedCount": 4,
      "dayStreak": 1,
      "trend": [
        { "interviewId": "i4", "date": "2026-11-20T10:00:00Z", "score": 58 },
        { "interviewId": "i3", "date": "2026-11-22T14:00:00Z", "score": 69 },
        { "interviewId": "i2", "date": "2026-11-24T09:30:00Z", "score": 64 },
        { "interviewId": "i1", "date": "2026-11-26T11:00:00Z", "score": 78 }
      ]
    },
    "skillMap": {
      "skills": [
        { "key": "communication", "label": "Communication", "score": 73 },
        { "key": "problem_solving", "label": "Problem solving", "score": 69 },
        { "key": "role_fit", "label": "Role fit", "score": 69 },
        { "key": "technical", "label": "Technical", "score": 63 },
        { "key": "confidence", "label": "Confidence", "score": 63 }
      ],
      "focusNext": {
        "key": "confidence",
        "label": "Confidence",
        "message": "Focus on confidence next."
      }
    },
    "recentReports": [
      { "id": "i1", "title": "Frontend Developer", "score": 78, "focus": "Technical" },
      { "id": "i2", "title": "React UI Engineer", "score": 64, "focus": "Behavioral" },
      { "id": "i3", "title": "Fullstack Intern", "score": 69, "focus": "Mixed" },
      { "id": "i4", "title": "JavaScript Basics", "score": 58, "focus": "Technical" }
    ]
  }
  ```

#### `GET /api/search?q=<query>`

- **UI Trigger:** `Ctrl+K` / Sidebar **Search** command palette.
- **Response (`200 OK`):**
  ```json
  {
    "interviews": [
      {
        "id": "i1",
        "title": "Frontend Developer",
        "focus": "Technical",
        "score": 78,
        "route": "/interview/i1/feedback/"
      }
    ]
  }
  ```

---

### 3.3 Interviews & Custom Builder

#### `GET /api/interviews`

- **UI Trigger:** **Your interviews and reports** section on `/dashboard/`.
- **Query Params:**
  - `focus`: `all` | `technical` | `behavioral` | `mixed`
  - `sort`: `recent` | `highest_score` | `lowest_score`
- **Response (`200 OK`):**
  ```json
  {
    "counts": {
      "all": 5,
      "technical": 2,
      "behavioral": 2,
      "mixed": 1
    },
    "items": [
      {
        "id": "i1",
        "role": "Frontend Developer",
        "level": "Junior",
        "focus": "Technical",
        "questionCount": 5,
        "estimatedMinutes": 13,
        "techStack": ["React", "TypeScript", "Next.js"],
        "status": "completed",
        "score": 78,
        "createdAt": "2026-11-26T11:00:00Z",
        "completedAt": "2026-11-26T11:14:00Z"
      },
      {
        "id": "i5",
        "role": "Product Designer",
        "level": "Mid",
        "focus": "Behavioral",
        "questionCount": 2,
        "estimatedMinutes": 6,
        "techStack": ["Figma"],
        "status": "not_started",
        "score": null,
        "createdAt": "2026-11-26T12:00:00Z",
        "completedAt": null
      }
    ]
  }
  ```

#### `POST /api/interviews`

- **UI Trigger:** Submitting the form on `/interview/` or clicking **Quick start** on `/dashboard/`.
- **Validation:** `level` in `["Student", "Junior", "Mid", "Senior"]`, `questionCount` in `[3, 5, 7, 10]` (or custom), `focus` in `["Technical", "Behavioral", "Mixed"]`, `techStack.length <= 8`.
- **Request:**
  ```json
  {
    "role": "Backend Engineer",
    "level": "Senior",
    "questionCount": 7,
    "focus": "Technical",
    "techStack": ["Go", "PostgreSQL", "Docker", "Rust"],
    "source": "form"
  }
  ```
- **Response (`201 Created`):**
  ```json
  {
    "id": "i6",
    "role": "Backend Engineer",
    "level": "Senior",
    "questionCount": 7,
    "estimatedMinutes": 18,
    "focus": "Technical",
    "techStack": ["Go", "PostgreSQL", "Docker", "Rust"],
    "status": "not_started",
    "redirectUrl": "/interview/i6/"
  }
  ```

#### `GET /api/interviews/:id`

- **UI Trigger:** Loading `/interview/[id]/` before starting the live session.
- **Response (`200 OK`):** Returns full interview configuration and pre-generated opening prompt/questions.

#### `POST /api/interviews/:id/retake`

- **UI Trigger:** Clicking **Retake** on `/dashboard/` cards or `/interview/[id]/feedback/`.
- **Response (`201 Created`):** Clones the interview configuration into a new `not_started` interview record and returns `{ "id": "i7", "redirectUrl": "/interview/i7/" }`.

---

### 3.4 Voice Setup & Live Interview Real-Time APIs

#### `POST /api/voice-setup/sessions`

- **UI Trigger:** Clicking **Start setup call** on `/interview/voice/`.
- **Response (`201 Created`):**
  ```json
  {
    "sessionId": "vs_99",
    "wsUrl": "wss://api.examify.dev/ws/voice-setup/vs_99",
    "iceServers": []
  }
  ```

#### `WS /ws/voice-setup/:sessionId`

- **Purpose:** Bidirectional audio/text stream where the AI assistant asks the user what role, level, focus, and tech stack they want to practice.
- **Client -> Server Events:** `audio_chunk` (PCM/Opus), `scratchpad_update` (`{ "text": "..." }`), `end_setup` (`{ "confirm": true }`).
- **Server -> Client Events:** `ai_audio_chunk`, `transcript_line` (`{ "speaker": "ai" | "user", "text": "...", "timestamp": "..." }`), `setup_completed` (`{ "interviewId": "i8", "redirectUrl": "/interview/i8/" }`).

#### `POST /api/interviews/:id/start`

- **UI Trigger:** Starting the live mock interview on `/interview/[id]/`.
- **Response (`200 OK`):** `{ "wsUrl": "wss://api.examify.dev/ws/interviews/i6/live", "startedAt": "2026-11-26T17:40:00Z" }`.

#### `WS /ws/interviews/:id/live`

- **Purpose:** Conducts the multi-turn voice interview, streams live captions/transcripts, tracks current question index (`1..questionCount`), and accepts scratchpad notes.
- **Client -> Server Events:** `audio_chunk`, `scratchpad_update`, `finish_answer`, `end_interview`.
- **Server -> Client Events:** `ai_audio_chunk`, `transcript_line`, `question_progress` (`{ "current": 2, "total": 5 }`), `interview_completed` (`{ "feedbackUrl": "/interview/i6/feedback/" }`).

#### `POST /api/interviews/:id/complete`

- **UI Trigger:** Ending an interview early or finalizing after the last question.
- **Response (`200 OK`):** Runs AI evaluation across the 5 skills, updates user's `progress.averageScore`, `completedCount`, `dayStreak`, and `skillMap`, and returns `{ "status": "completed", "feedbackUrl": "/interview/i6/feedback/" }`.

---

### 3.5 Feedback Report & Transcript

#### `GET /api/interviews/:id/feedback`

- **UI Trigger:** Rendering `/interview/[id]/feedback/` (`Overview` and `Transcript` tabs).
- **Response (`200 OK`):**
  ```json
  {
    "interviewId": "i1",
    "role": "Frontend Developer",
    "level": "Junior",
    "focus": "Technical",
    "completedAt": "2026-11-26T11:14:00Z",
    "overallScore": 78,
    "scoreBand": "Strong",
    "workOnNext": {
      "skill": "Technical",
      "score": 74,
      "advice": "Go deeper on React reconciliation and state synchronization edge cases."
    },
    "skills": [
      {
        "key": "communication",
        "label": "Communication",
        "score": 82,
        "summary": "Clear, structured explanations."
      },
      {
        "key": "problem_solving",
        "label": "Problem solving",
        "score": 80,
        "summary": "Strong step-by-step debugging."
      },
      {
        "key": "role_fit",
        "label": "Role fit",
        "score": 79,
        "summary": "Solid grasp of frontend workflows."
      },
      {
        "key": "technical",
        "label": "Technical",
        "score": 74,
        "summary": "Expand on rendering internals."
      },
      {
        "key": "confidence",
        "label": "Confidence",
        "score": 75,
        "summary": "Steady pacing; fewer filler words needed."
      }
    ],
    "radarData": {
      "axes": ["Communication", "Technical", "Problem solving", "Role fit", "Confidence"],
      "values": [82, 74, 80, 79, 75]
    },
    "transcript": [
      {
        "id": "t1",
        "speaker": "interviewer",
        "text": "Walk me through how you prevent unnecessary re-renders in React.",
        "timestamp": "00:12"
      },
      {
        "id": "t2",
        "speaker": "candidate",
        "text": "I start by profiling with React DevTools before reaching for memoization...",
        "timestamp": "00:28"
      }
    ]
  }
  ```

#### `GET /api/interviews/:id/feedback/export`

- **UI Trigger:** **Export PDF** button on `/interview/[id]/feedback/`.
- **Response (`200 OK`):** `Content-Type: application/pdf` binary stream (or structured print-ready payload).

---

### 3.6 Settings & Security

#### `GET /api/settings`

- **UI Trigger:** Loading `/settings/`.
- **Response (`200 OK`):**
  ```json
  {
    "profile": {
      "name": "Aarav Mehta",
      "email": "aarav@example.com",
      "avatarUrl": null,
      "targetRole": "Frontend Developer",
      "level": "Junior",
      "techStack": ["React", "TypeScript", "Next.js"]
    },
    "preferences": {
      "liveCaptions": true,
      "theme": "dark"
    }
  }
  ```

#### `PATCH /api/settings/profile`

- **UI Trigger:** **Save changes** on `/settings/` (`Profile` tab).
- **Request:** `{ "name": "Aarav Mehta", "targetRole": "Frontend Developer", "level": "Mid", "techStack": ["React", "TypeScript", "Next.js"], "avatarUrl": "..." }`
- **Response (`200 OK`):** Returns updated `profile` object (triggers `"Profile saved"` toast).

#### `PATCH /api/settings/preferences`

- **UI Trigger:** Toggling `Live captions` or changing `Appearance` (`Light` | `Dark` | `System`).
- **Request:** `{ "liveCaptions": false, "theme": "light" }`
- **Response (`200 OK`):** Returns updated `preferences`.

#### `PATCH /api/settings/password`

- **UI Trigger:** Password update form on `Security` tab.
- **Request:** `{ "currentPassword": "...", "newPassword": "..." }`
- **Response (`200 OK`):** `{ "updated": true }`

#### `GET /api/settings/sessions`

- **UI Trigger:** Active sessions list on `Security` tab.
- **Response (`200 OK`):** `{ "sessions": [{ "id": "sess_1", "device": "Chrome on Linux", "lastActiveAt": "2026-11-26T17:30:00Z", "current": true }] }`

#### `DELETE /api/settings/account`

- **UI Trigger:** **Delete account** action on `Security` tab.
- **Request:** `{ "confirmEmail": "aarav@example.com" }`
- **Response (`204 No Content`)**

---

## 4. Core Database Entities

1. **User**: `id`, `name`, `email` (unique), `passwordHash` (nullable for Google OAuth), `googleId`, `avatarUrl`, `targetRole`, `level`, `techStack[]`, `liveCaptions`, `theme`, `dayStreak`, `lastPracticeDate`, `createdAt`.
2. **Interview**: `id`, `userId`, `role`, `level`, `focus` (`Technical` | `Behavioral` | `Mixed`), `questionCount`, `estimatedMinutes`, `techStack[]`, `status` (`not_started` | `in_progress` | `completed`), `source` (`form` | `voice` | `quick_start` | `retake`), `overallScore`, `createdAt`, `completedAt`.
3. **InterviewTurn**: `id`, `interviewId`, `orderIndex`, `speaker` (`interviewer` | `candidate`), `text`, `audioUrl` (optional), `timestampOffset`.
4. **FeedbackReport**: `id`, `interviewId` (unique), `overallScore`, `scoreBand`, `workOnNextSkill`, `workOnNextScore`, `workOnNextAdvice`, `skillsJson` (5 axes with score + summary), `createdAt`.
5. **UserSession**: `id`, `userId`, `refreshTokenHash`, `userAgent`, `ipAddress`, `lastActiveAt`, `expiresAt`.
