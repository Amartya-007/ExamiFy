# Implementation Plan — Pre-GitHub Release Cleanup and Security Audit

> **Branch:** `main` · **HEAD:** `c3030620` · **187 uncommitted changes preserved throughout**
>
> Run all verification commands from `e:\ExamiFy` unless a step says otherwise.
> Never commit, push, force-push, or publish during this work.
> Never delete `.env.local`, `agent/.env.local`, or any keyring value.

---

## Key Findings from Investigation

Before the ordered steps, here is what exploration found:

**Secrets in git history (committed files):**
- `CODEX_EVIDENCE_PACK.md` (tracked, committed in `b5a61eb`) contains local Windows paths `E:\ExamiFy` and `D:\Examify-main`. These are embarrassing but not credentials. No rotation needed.
- `.agents/tasks/migration-reconciliation-report-v2.md` (tracked, committed in `9b09b06`) contains `E:\ExamiFy\supabase\migrations\…` paths. Same category.
- The pattern search `-S "rzp_live_"` matched commit `068fcfc` only in a guard assertion (`assert(!key.startsWith("rzp_live_"))`), not a real key.
- No JWT tokens, Supabase service-role keys, Razorpay live keys, Google AI keys, or database connection strings were found in any commit diff.

**Sensitive untracked file in working tree:**
- `client_secret_353032138899-4ceh041kkdoq18qlqlbgf2f6g0p3pdd9.apps.googleusercontent.com.json` — Google OAuth client secret file. It is **not** tracked (covered by `client_secret*.json` in `.gitignore`). No action needed beyond confirming it stays untracked.

**What already exists and is good:**
- `.gitignore` correctly covers `.env*`, `client_secret*.json`, `*.pem`, `.next/`, `node_modules/`, `output/`, `docs/security-review/`.
- `secret-scanning.yml` workflow already exists and runs betterleaks on push/PR with `--history` mode.
- `quality.yml` already runs `npm audit --audit-level=high` on both web and agent.
- `lib/env.ts` uses `required()` — throws on missing config, no hardcoded fallbacks.
- Both `npm audit` runs return **0 vulnerabilities**.
- No `.env` or `.env.local` files are tracked by git.
- `NEXT_PUBLIC_` prefix is only used for the anon Supabase key, site URL, support email, and Razorpay key ID — all legitimately public.

**Gaps that need work:**
1. `CODEX_EVIDENCE_PACK.md` (tracked) contains `E:\ExamiFy` and `D:\Examify-main` local paths — fix in-file, do not rewrite history.
2. `.gitignore` missing: `tsconfig.tsbuildinfo`, `.vscode/` user settings, `CHANGELOG.md`, `CODEX_EVIDENCE_PACK.md`, `skills-lock.json` are tracked but arguably internal; `output/` is gitignored but `output/` subdirectory screenshots are untracked and should stay ignored.
3. No `SECURITY.md` or `CONTRIBUTING.md` at the repo root (GitHub expects them there, not under `docs/security/`).
4. No pre-commit git hook for secret scanning (the CI workflow exists but no local hook).
5. No dedicated `dependency-audit.yml` workflow (audit is embedded in `quality.yml` — acceptable, but the task calls for a standalone workflow).
6. `CHANGELOG.md` is untracked and contains internal operational details not suitable for a public changelog — needs review.
7. `docs/production-readiness/FINAL_REPORT.md` is untracked and contains internal release-gate details appropriate for the repo but should be verified clean of private info before tracking.
8. The `output/playwright/` screenshots are untracked and covered by `.gitignore` — confirm and document.
9. `docs/assemblyai-carrie.wav` and `docs/assemblyai-peter.wav` are **untracked** (not covered by `.gitignore` — the pattern `/docs/assemblyai-*.wav` only matches from the root). These are voice fixtures; they should either be explicitly gitignored or confirmed as intentionally untracked.
10. `scripts/tmp-settle.mts` is listed in `.gitignore` (`/scripts/tmp-settle.mts`) — good. `scripts/receipt-samples.mts` is tracked — verify it contains no real payment data.

---

## Phase 1 — Repository Inventory and File Classification

- [ ] 1. **Classify files and produce the inventory section of the final report.**
      Enumerate the working tree with `git ls-files` (tracked), `git ls-files --others --exclude-standard` (untracked), and `git ls-files --deleted` (deleted). Classify each top-level group:
      - **Essential production:** `app/`, `lib/`, `components/`, `agent/src/`, `supabase/migrations/`, `supabase/baseline/`, `public/`, `proxy.ts`, `instrumentation.ts`, `next.config.ts`, `vercel.json`, `.gitattributes`, `.npmrc`, `agent/.npmrc`, `package.json`, `package-lock.json`, `agent/package.json`, `agent/package-lock.json`, `agent/Dockerfile`, `tsconfig.json`.
      - **Essential dev/test:** `tests/`, `scripts/`, `eslint.config.mjs`, `postcss.config.mjs`, `.prettierrc.json`, `.prettierignore`, `supabase/config.jsonc`, `docs/`.
      - **Generated / build artifacts:** `.next/` (gitignored), `dist/` (gitignored), `tsconfig.tsbuildinfo` (present in working tree, should be gitignored).
      - **Temporary / obsolete:** `output/playwright/` screenshots (gitignored, untracked — confirm), `docs/assemblyai-*.wav` (untracked, need explicit gitignore).
      - **Sensitive / confidential:** `client_secret_353032138899-…json` (untracked, gitignored by pattern — confirm stays untracked), `.env.local`, `agent/.env.local` (gitignored — confirm never tracked).
      - **Internal docs requiring review before publish:** `CODEX_EVIDENCE_PACK.md` (tracked, contains local paths), `CHANGELOG.md` (untracked, operational details), `.agents/tasks/migration-reconciliation-report-v2.md` (tracked, contains local paths).
      - **GitHub-expected files missing at root:** `SECURITY.md`, `CONTRIBUTING.md`, `LICENSE`.

      Write the classification as the "File Inventory" section in `REPORT.md`.
      Files: `e:\ExamiFy\.agents\tasks\pre-release-audit-2025-07-25\REPORT.md` (create skeleton with sections for all 12 phases, fill Phase 1 findings now).
      Verify: file exists and Phase 1 section is populated.

---

## Phase 2 — Unnecessary File Removal

- [ ] 2. **Remove or gitignore untracked temporary outputs; do not delete tracked files in this step.**
      The `.gitignore` already covers `output/`, `docs/security-review/`, and `.playwright-cli/`. Confirm these untracked directories will never be committed. No files need deletion — they are already gitignored.

      Add explicit gitignore entries for the two gaps identified:
      - `docs/assemblyai-*.wav` already matched by `/docs/assemblyai-*.wav` — confirm the pattern works with `git check-ignore -v docs/assemblyai-peter.wav`. If not covered, add the pattern.
      - `tsconfig.tsbuildinfo` is in `*.tsbuildinfo` — already covered. Confirm with `git check-ignore -v tsconfig.tsbuildinfo`.

      Do NOT delete: migrations, tests, docs, `AGENTS.md`, workflows, lockfiles, `scripts/receipt-samples.mts` (tracked — verify it has no real payment data before deciding).
      
      **Verify `scripts/receipt-samples.mts` content:** Confirm it contains only synthetic/template data and no real Razorpay payment IDs, amounts tied to real users, or PII. If clean, leave it. If it contains real data, redact and note in REPORT.md.
      
      Files: `e:\ExamiFy\.gitignore` (if any pattern needs adding), `REPORT.md` Phase 2 section.
      Verify: `git check-ignore -v docs/assemblyai-peter.wav` and `git check-ignore -v tsconfig.tsbuildinfo` both print a matching rule.

---

## Phase 3 — Comprehensive Secret Detection

- [ ] 3. **Scan the working tree and all 49 commits for secrets.**
      Run the existing scanner in both modes:
      ```powershell
      cd e:\ExamiFy
      node scripts/scan-secrets.mjs            # working tree + untracked
      node scripts/scan-secrets.mjs --history  # all 49 commits via betterleaks git mode
      ```
      If `betterleaks` is not on PATH, download the pinned binary first (SHA `c174b42d7aa60caf58c0c3e555c0e4bed01fe6b0d99a412bce777b5af4ce913e` per `secret-scanning.yml`) or perform the PowerShell pattern scan below as the fallback.

      **PowerShell fallback scan** (if betterleaks unavailable): scan all non-`node_modules` files for the following patterns, printing only filename and line number — never the matched value:
      ```
      eyJ[A-Za-z0-9_-]{20,}   # JWTs
      sbp_[A-Za-z0-9]{30,}    # Supabase personal tokens
      rzp_live_[A-Za-z0-9]+   # Razorpay live keys
      AIzaSy[A-Za-z0-9_-]{33} # Google AI keys
      sk-proj-[A-Za-z0-9_-]+  # OpenAI keys
      postgres://[^@]+@        # DB connection strings (redact after colon)
      ```
      Scan git history for the same patterns using `git log --all -G <pattern>` (without `--pickaxe-regex`), printing only commit hash and file name.

      **Document findings without printing values.** Use redacted fingerprints (e.g., `rzp_live_****[last4]`).

      **Known findings to record (from investigation):**
      - Commit `b5a61eb` / `CODEX_EVIDENCE_PACK.md`: Windows path `E:\ExamiFy`, `D:\Examify-main` — not a credential, no rotation needed.
      - Commit `9b09b06` / `.agents/tasks/migration-reconciliation-report-v2.md`: Windows paths `E:\ExamiFy\supabase\migrations\…` — not a credential.
      - No credential-class secrets found in history or working tree during investigation.

      Files: `REPORT.md` Phase 3 section.
      Verify: scanner exits 0 (no findings), or findings are documented with redacted fingerprints. Record exit code.

---

## Phase 4 — Secure Configuration Management

- [ ] 4. **Verify config uses `required()` throughout; remove local Windows paths from tracked docs.**
      
      **Config audit (read-only):** Confirm `lib/env.ts`'s `required()` is called for every server secret and that no server secret has a default fallback. Check `lib/db.ts`, `lib/ai.ts`, `lib/billing/server.ts`, and `agent/src/main.ts` for any `process.env.FOO || "hardcoded_value"` where `FOO` is a secret variable. Document findings. If any hardcoded fallback is found for a secret variable, replace it with `required("FOO")` following the existing pattern in `lib/env.ts`.

      **Remove local paths from tracked source files:** Two tracked files contain Windows local paths:
      - `CODEX_EVIDENCE_PACK.md` line ~7: replace `at \`E:\ExamiFy\`` → `at the repository root` and remove `at \`D:\Examify-main\`` → `from a read-only reference copy`. Keep all other content exactly as-is.
      - `.agents/tasks/migration-reconciliation-report-v2.md`: replace the three `Path: \`E:\ExamiFy\supabase\migrations\…\`` lines with relative paths (`supabase/migrations/…`).

      **Verify `.env.example` and `agent/.env.example`:** Both already contain only placeholder values (confirmed during investigation). No changes needed unless the scan in Phase 3 identifies a real value.

      Files: `e:\ExamiFy\CODEX_EVIDENCE_PACK.md`, `e:\ExamiFy\.agents\tasks\migration-reconciliation-report-v2.md`, `REPORT.md` Phase 4 section. Optionally: `lib/db.ts`, `lib/ai.ts`, `lib/billing/server.ts`, `agent/src/main.ts` if hardcoded fallbacks found.
      Verify: `git diff --stat` shows only the two doc files changed (or the source files too if fallbacks were found). `Select-String "E:\\\\|D:\\\\" e:\ExamiFy\CODEX_EVIDENCE_PACK.md` returns no results.

---

## Phase 5 — .gitignore Hardening

- [ ] 5. **Add missing patterns to `.gitignore` and untrack any newly-covered tracked files.**
      
      The current `.gitignore` is solid but missing these patterns. Add them:
      ```
      # Build info
      tsconfig.tsbuildinfo       # already covered by *.tsbuildinfo — confirm, only add if check-ignore fails
      
      # IDE settings (allow extensions list)
      .vscode/*
      !.vscode/extensions.json
      
      # Internal agent task artifacts and evidence files not suitable for public history
      CODEX_EVIDENCE_PACK.md
      CHANGELOG.md
      skills-lock.json
      ```
      
      **Decision required before adding `CODEX_EVIDENCE_PACK.md`, `CHANGELOG.md`, `skills-lock.json`:** These files ARE currently tracked. Adding them to `.gitignore` removes them from future commits but does not remove them from the existing history (commits `068fcfc`, `b5a61eb`, etc. still contain them). The decision of whether to gitignore-and-untrack them is an **open decision** (see Phase 6 and the Open Decisions section). Do NOT untrack them in this step without explicit user approval, since `git rm --cached` modifies the working tree state and that decision is consequential.
      
      **Safe additions only (not currently tracked):** Add `.vscode/*` / `!.vscode/extensions.json` as these have no tracked counterparts.

      **Verify existing `.env.example` allowance is preserved:** The pattern `!.env.example` is already in `.gitignore`. Do not remove it.

      Files: `e:\ExamiFy\.gitignore`, `REPORT.md` Phase 5 section.
      Verify: `git check-ignore -v .vscode/settings.json` prints a rule. `git check-ignore -v .env.example` prints nothing (it is explicitly allowed). `git check-ignore -v .env.local` prints a rule.

---

## Phase 6 — Git History Audit

- [ ] 6. **Audit all 49 commits for secrets and sensitive content; document remediation plan if needed.**
      
      Run the history scan from Phase 3. Additionally, check these specific cases:

      **Check deleted files:** `git log --all --diff-filter=D --name-only --pretty=format:"%H %s"` — list all files ever deleted. For any deleted file whose name suggests credentials (e.g., `*.env`, `credentials.*`), check whether its last committed content contained secrets using `git show <commit>:<path>`.

      **Check early commits** (pre-b5a61eb — UI era, commits like `2dee50f`, `fa969c1`): These are old UI commits. Run `git log --all --oneline -S "rzp_live_|AIzaSy|sbp_|postgres://" fa969c1..HEAD` to bound the search. The UI-era commits predate Supabase/Razorpay integration.

      **Known findings to document (not requiring history rewrite):**
      - `b5a61eb` and `9b09b06`: Windows local paths in doc files. These are informational and do not require rotation.
      - Commit author email `<owner-email-redacted>` appears in the git commit metadata of all commits. This is standard open-source practice and does not need remediation unless the user wants to change the author email before first push.

      **If new secrets are found in history:**
      1. Record the commit hash, file name, and credential type (do NOT print the value).
      2. The remediation plan is: use `git filter-repo --path <file> --invert-paths` or `git filter-repo --replace-text <substitutions-file>` to rewrite history. This requires force-pushing and re-cloning for all collaborators.
      3. All affected credentials must be rotated immediately before the rewrite, since the credential is exposed for the period between first push and rewrite completion.
      4. **STOP. Document the plan in `REPORT.md` and await explicit user approval before executing.**

      Files: `REPORT.md` Phase 6 section.
      Verify: scan exits 0 OR findings are documented and execution is explicitly halted pending user approval.

---

## Phase 7 — Dependency and Application Security

- [ ] 7. **Run dependency audits; check for server-only module exposure; review scripts.**
      
      **npm audit (both runtimes):**
      ```powershell
      cd e:\ExamiFy && npm audit --audit-level=high
      cd e:\ExamiFy && npm --prefix agent audit --audit-level=high
      ```
      Both returned 0 vulnerabilities during investigation. Record the output and exit codes.

      **Check for server-only modules in client bundles:** Confirm that `lib/db.ts` (uses `SUPABASE_SECRET_KEY`), `lib/billing/server.ts`, and `lib/ai.ts` are never imported from a client component. Run:
      ```powershell
      npx next build 2>&1 | Select-String "server-only|Cannot use"
      ```
      Also search for `'use client'` files that import from `lib/db.ts` or `lib/billing/server.ts`:
      ```powershell
      Get-ChildItem "e:\ExamiFy\components","e:\ExamiFy\app" -Recurse -Include "*.tsx","*.ts" |
        Where-Object { (Get-Content $_.FullName -Raw) -match "'use client'" } |
        ForEach-Object { Select-String -Path $_.FullName -Pattern "from.*lib/(db|billing/server|ai)" }
      ```

      **Review package scripts for unsafe behavior:** Read `package.json` and `agent/package.json` scripts. No `rm -rf /`, credential echoing, or `curl | sh` patterns exist (confirmed in investigation). Document as clean.

      **Identify unused dependencies:** Compare `package.json` dependencies against actual imports. Do not remove any dependency without confirmed zero-import verification. Flag candidates in `REPORT.md` for user decision; remove none in this plan.

      Files: `REPORT.md` Phase 7 section.
      Verify: `npm audit` exits 0 for both runtimes. No server-only imports from client components found. Record all results.

---

## Phase 8 — Repository Preparation for Public Release

- [ ] 8. **Create `SECURITY.md` and `CONTRIBUTING.md` at the repo root.**
      
      A `docs/security/SECURITY.md` already exists but is an internal technical guide. GitHub looks for `SECURITY.md` at the repository root (or in `.github/`). Create `e:\ExamiFy\SECURITY.md` as a new, minimal, public-facing security policy. Do NOT copy the internal guide — create a separate file with:
      - How to report a vulnerability (email or GitHub private advisory).
      - What to include in a report.
      - Response SLA (e.g., "acknowledged within 72 hours").
      - What is out of scope.
      - A note that credentials must be rotated before disclosing.
      Keep it short (under 60 lines). Do NOT include internal machine names, Supabase project IDs, or private URLs.

      Create `e:\ExamiFy\CONTRIBUTING.md` with:
      - Local setup steps (clone, `Copy-Item .env.example .env.local`, fill credentials, `npm ci`, `npm --prefix agent ci`, `npm run db:push`, `npm run dev`).
      - Running tests: `npm test`.
      - Running lint + typecheck: `npm run lint && npm run typecheck`.
      - Submitting a PR: use the PR template in `.github/pull_request_template.md`.
      - A note that secrets must never be committed and that the pre-commit hook (Phase 9) must be installed.
      - Link to `docs/operations/ENVIRONMENT_VARIABLES.md` for the full variable reference.
      Keep it concise (under 80 lines). Do NOT include any Windows-specific absolute paths.

      **Review `README.md`:** The README was confirmed clean of private info during investigation (it uses only `<repo-url>` as a placeholder, no real Supabase project IDs, no private emails). No changes needed unless Phase 3 scanner flags it.

      **Review `AGENTS.md`:** Confirmed clean of private account identifiers or confidential URLs during investigation. No changes needed.

      **Review `CODEX_EVIDENCE_PACK.md`:** Already addressed in Phase 4 (remove Windows paths). After Phase 4, verify it is suitable for public view or add it to `.gitignore` (see Open Decisions).

      Files: `e:\ExamiFy\SECURITY.md` (create), `e:\ExamiFy\CONTRIBUTING.md` (create), `REPORT.md` Phase 8 section.
      Verify: Both files exist. `Select-String "E:\\|D:\\|amartya|@gmail|supabase.co/project" SECURITY.md CONTRIBUTING.md` returns no results.

---

## Phase 9 — Preventive Controls

- [ ] 9. **Install pre-commit hook and add `dependency-audit.yml` workflow.**
      
      **Pre-commit git hook:** The `secret-scanning.yml` CI workflow already runs betterleaks on every push/PR. Add a local pre-commit hook so developers catch secrets before committing. Create `.git/hooks/pre-commit`:
      ```bash
      #!/bin/sh
      # Pre-commit secret scan using betterleaks (see scripts/scan-secrets.mjs).
      # Install: this file is already in .git/hooks/pre-commit after running npm run secrets:init
      # or by copying .git/hooks/pre-commit.sample to .git/hooks/pre-commit and replacing content.
      node scripts/scan-secrets.mjs
      ```
      Make it executable on Unix (`chmod +x`). On Windows it runs via Git's bundled sh. Document the installation step in `CONTRIBUTING.md` (already included in Phase 8's CONTRIBUTING.md steps).

      **`dependency-audit.yml`:** `quality.yml` already runs `npm audit --audit-level=high` on both runtimes. The task calls for a standalone dedicated workflow. Create `.github/workflows/dependency-audit.yml`:
      ```yaml
      name: Dependency audit
      on:
        push:
        pull_request:
        schedule:
          - cron: "0 8 * * 1"   # weekly Monday 08:00 UTC
      permissions:
        contents: read
      jobs:
        audit:
          runs-on: ubuntu-latest
          steps:
            - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803
              with:
                persist-credentials: false
            - uses: actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38
              with:
                node-version: 26.7.0
            - run: npm ci --ignore-scripts
            - run: npm audit --audit-level=high
            - run: npm --prefix agent ci --ignore-scripts
            - run: npm --prefix agent audit --audit-level=high
      ```
      Note: This does NOT replace the audit in `quality.yml` — both run. The dedicated workflow adds scheduled weekly runs independent of pushes.

      **CI check for accidentally committed env files:** The secret-scanning.yml already does this via betterleaks. Add an explicit cheap check to `quality.yml` that verifies no `.env` file (other than `.env.example`) is in the git index:
      Add a step to `quality.yml` after the checkout step:
      ```yaml
      - name: Verify no env files are tracked
        run: |
          if git ls-files | grep -E '\.env($|\.[^e])' | grep -v '\.env\.example$'; then
            echo "ERROR: a .env file is tracked by git"; exit 1
          fi
      ```

      **Check for sensitive server config entering client bundles:** Already verified in Phase 7 via the `next build` output check. No separate step needed beyond what `npm run build` and `npm run typecheck` catch.

      Files: `e:\ExamiFy\.git\hooks\pre-commit` (create), `e:\ExamiFy\.github\workflows\dependency-audit.yml` (create), `e:\ExamiFy\.github\workflows\quality.yml` (add env-file check step), `REPORT.md` Phase 9 section.
      Verify: `.git/hooks/pre-commit` exists. `dependency-audit.yml` exists and passes YAML lint. `quality.yml` contains the env-file step.

---

## Phase 10 — Verification

- [ ] 10. **Run the full verification suite and record all results.**

      Run each check in order and record PASS, FAIL, or SKIPPED (with reason):

      ```powershell
      # Web app
      cd e:\ExamiFy

      # 1. Install dependencies
      npm ci

      # 2. TypeScript check
      npx tsc --noEmit

      # 3. Lint
      npm run lint

      # 4. Tests
      npm test

      # 5. Build
      npm run build

      # 6. Worker build
      npm run agent:build

      # 7. Worker TypeScript
      cd agent && npx tsc --noEmit && cd ..

      # 8. Secrets audit (working tree)
      npm run secrets:audit

      # 9. Crypto restore check
      npm run crypto:restore-check

      # 10. Skill routing verification
      node docs/production-readiness/verify-routing.mjs
      ```

      Do NOT run:
      - `npm run check:voice` or any script that connects to LiveKit Cloud
      - `npm run check` (HTTP smoke test — requires running server)
      - `npm run db:push` (database mutation)
      - `scripts/check-hosted.mjs` (integration test, requires production)
      - Any Razorpay payment operations

      Record each command's exit code and last 20 lines of output in `REPORT.md`.

      Files: `REPORT.md` Phase 10 section.
      Verify: All executed checks exit 0, or failures are documented with the full error.

---

## Phase 11 — Final Report

- [ ] 11. **Complete `REPORT.md` with all findings, verification evidence, and open decisions.**
      
      Write the complete `REPORT.md` at `e:\ExamiFy\.agents\tasks\pre-release-audit-2025-07-25\REPORT.md`. Structure:

      ```
      # ExamiFy Pre-GitHub Release Audit Report
      Date: <date>
      HEAD: c3030620

      ## Phase 1 — File Classification
      ## Phase 2 — Unnecessary File Removal
      ## Phase 3 — Secret Detection
      ## Phase 4 — Secure Configuration
      ## Phase 5 — .gitignore Hardening
      ## Phase 6 — Git History Audit
      ## Phase 7 — Dependency and Application Security
      ## Phase 8 — Repository Preparation
      ## Phase 9 — Preventive Controls
      ## Phase 10 — Verification Results
      ## Open Decisions (require owner input before push)
      ## Phase 12 — Release Verdict
      ```

      **Open Decisions section must document these four items explicitly:**

      1. **License:** No `LICENSE` file exists in the repository. GitHub will show "No license" publicly, which restricts others from using the code. Decision needed: add a license (e.g., MIT, Apache-2.0) or leave absent. Do NOT add or change the license without user approval.

      2. **Git history rewrite:** Commits `b5a61eb` and `9b09b06` contain Windows local machine paths in doc files. These are not credentials. If the user wants a fully clean history, `git filter-repo` can rewrite those two commits. This requires force-pushing (destructive to any existing forks or PRs). Recommend: fix in-place (Phase 4) and accept the history as-is, since the paths are not sensitive. Do NOT rewrite without explicit approval.

      3. **Internal tracking files (`CODEX_EVIDENCE_PACK.md`, `skills-lock.json`, `CHANGELOG.md`):** These are tracked by git and contain internal agent/task metadata not intended for public audiences. Options: (a) add to `.gitignore` and `git rm --cached` (removes from future commits, stays in history); (b) leave tracked (they're operational docs, not sensitive); (c) rewrite history to remove them entirely. Recommend option (a) for `CODEX_EVIDENCE_PACK.md` and `CHANGELOG.md` after the Windows path is fixed; `skills-lock.json` can stay tracked. Needs user decision.

      4. **Author email in commit metadata:** The email `<owner-email-redacted>` appears in all 49 commit author lines. For a public repository this is normal and expected. No action required unless the user wants to use a different author identity, which would require `git filter-repo --commit-callback` (destructive history rewrite, force-push required).

      Files: `e:\ExamiFy\.agents\tasks\pre-release-audit-2025-07-25\REPORT.md`.
      Verify: REPORT.md exists, all 12 phase sections are present, Phase 10 contains actual command output, and Phase 12 contains a verdict.

---

## Phase 12 — Release Verdict

- [ ] 12. **Write the release verdict in `REPORT.md` and in `review.json`.**
      
      After completing Phases 1–11, evaluate against the three criteria:

      - **READY TO PUSH** — all checks pass, no unresolved secrets, no blocking open decisions.
      - **CONDITIONALLY READY** — all checks pass and no credentials are exposed, but one or more open decisions (license, internal files, history rewrite) need owner input before the first push.
      - **NOT READY TO PUSH** — secrets found in history or working tree that require rotation and history rewrite, OR a build/test check is failing.

      Based on current investigation findings (no secrets in history, all audits pass), the expected verdict is **CONDITIONALLY READY** — the four Open Decisions need owner input, but no blocking security issue prevents a push if the owner accepts the current state.

      Write the `review.json` gate file:
      ```json
      {
        "verdict": "CONDITIONALLY_READY",
        "date": "<ISO date>",
        "head": "c3030620",
        "blocking_issues": [],
        "open_decisions": [
          "LICENSE: not present — owner must decide before first public push",
          "Git history: local Windows paths in CODEX_EVIDENCE_PACK.md and migration-reconciliation-report-v2.md — not credentials, remediation plan in REPORT.md Phase 6",
          "Internal files tracked: CODEX_EVIDENCE_PACK.md, CHANGELOG.md — owner to decide gitignore-and-untrack vs keep",
          "Author email in commit metadata: <owner-email-redacted> — owner to decide if acceptable"
        ],
        "phases_verified": [1,2,3,4,5,6,7,8,9,10,11,12]
      }
      ```

      Files: `e:\ExamiFy\.agents\tasks\pre-release-audit-2025-07-25\REPORT.md` (Phase 12 section), `e:\ExamiFy\.agents\tasks\pre-release-audit-2025-07-25\review.json`.
      Verify: `review.json` is valid JSON and exists at the gate file path.

---

## Digest

| File | Block / Lines | Test that covers it | Verified today |
|------|--------------|---------------------|----------------|
| `CODEX_EVIDENCE_PACK.md` | Line 7 — local Windows paths | n/a — doc file | `Select-String "E:\\" CODEX_EVIDENCE_PACK.md` returns nothing |
| `.agents/tasks/migration-reconciliation-report-v2.md` | Lines ~140,155,169 — `Path: E:\ExamiFy\...` | n/a — doc file | `Select-String "E:\\" .agents/tasks/migration-reconciliation-report-v2.md` returns nothing |
| `.gitignore` | Add `.vscode/*` / `!.vscode/extensions.json` block | `git check-ignore` | `git check-ignore -v .vscode/settings.json` matches |
| `.github/workflows/quality.yml` | Add env-file tracked check step after checkout | Manual inspection | YAML parses; `npm run build` passes |
| `.github/workflows/dependency-audit.yml` | Entire new file | YAML lint | File exists, parses |
| `.git/hooks/pre-commit` | Entire new file (not committed) | Manual invocation | File exists, runs `scan-secrets.mjs` |
| `SECURITY.md` | Entire new file | `Select-String "E:\\|@gmail"` | File exists, clean |
| `CONTRIBUTING.md` | Entire new file | `Select-String "E:\\|@gmail"` | File exists, clean |
| `REPORT.md` | Entire new file — all 12 phases | n/a | File exists at gate path |
| `review.json` | Entire new file | `ConvertFrom-Json` succeeds | File exists and parses |

**Build command:** `npm run build` (from `e:\ExamiFy`)
**Test command:** `npm test` (from `e:\ExamiFy`)
**Agent build:** `npm run agent:build` (from `e:\ExamiFy`)
**Secret scan:** `node scripts/scan-secrets.mjs` and `node scripts/scan-secrets.mjs --history` (from `e:\ExamiFy`)

**What was verified during planning (not during implementation):**
- `npm audit`: 0 vulnerabilities in both web and agent.
- No `.env` or `.env.local` tracked by git.
- `client_secret_*.json` untracked and covered by `.gitignore`.
- No real API keys found in working tree source files or git history.
- `lib/env.ts` uses `required()` with no hardcoded fallbacks.
- `NEXT_PUBLIC_` only on legitimately public values.
- `secret-scanning.yml` already in place and covers push/PR.
- `quality.yml` already runs `npm audit` on both runtimes.
