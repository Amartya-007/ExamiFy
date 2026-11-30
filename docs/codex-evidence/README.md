# Codex evidence and submission checklist

This folder records development and validation evidence that can be tied to source files, commits, or command output. It separates verified facts from unavailable history. It contains no credentials or customer transaction details.

## Evidence index

- [Billing Phase 3 implementation and deployment verification](billing-phase-3.md)

## Submission-readiness checklist

Status is based on the current local workspace and a read-only inspection of the public repository's `main` branch on 2026-11-28. “Later phase” items are tracked here without expanding the current billing task.

| Requirement                                        | Current status                                                                                                                                | Follow-up                                                                                   |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Complete source code                               | Present in the local workspace; current billing implementation is not published.                                                              | Review and publish the intended source after the worktree is reviewed.                      |
| Meaningful commit history                          | Local `main` has three commits; current broad changes are uncommitted, and no Git remote is configured.                                       | Preserve history; make scoped, reviewable commits after confirming the intended change set. |
| Project-specific `AGENTS.md`                       | Present locally; absent from public `main`.                                                                                                   | Include in a future reviewed repository update.                                             |
| README and setup instructions                      | Present locally; public README is an older snapshot.                                                                                          | Reconcile setup and deployment instructions when preparing the public update.               |
| Safe `.env.example`                                | Present locally; values are placeholders. The ignored local `.env` is not included in the scan or this evidence.                              | Verify the example against deployed environments before publishing.                         |
| `.gitignore`                                       | Present locally; `git check-ignore .env` confirms the local secret file is ignored.                                                           | Inspect the public copy and scan commit history before publishing.                          |
| Architecture and deployment documentation          | Local implementation and billing operations documents exist. Public `main` does not contain the billing operations guide.                     | Confirm architecture documentation is complete in a later documentation pass.               |
| Automated tests                                    | Local `npm test` passes 55 tests; tests are not present in the inspected public tree.                                                         | Publish tests with the corresponding source and migrations.                                 |
| GitHub Actions                                     | No local `.github/workflows` directory was found.                                                                                             | Add build, lint, typecheck, and test workflow in a later repository-readiness phase.        |
| Structured Codex evidence pack                     | This local folder and its first billing evidence note are created; neither is on public `main`.                                               | Add evidence for the remaining lifecycle stages as work is performed.                       |
| Public live URL or runnable release                | A URL appears in the local environment template, but its availability and deployment were not verified.                                       | Confirm the production or preview URL, or provide a reproducible release workflow.          |
| Secret, personal-data, and provenance review       | A targeted source scan found no high-confidence credential literals. It did not scan the full Git history or establish code/audio provenance. | Run a history-aware secret scan and review untracked speaker audio before publication.      |
| Optional Codex PR reviews, scheduled tasks, skills | Not evaluated in this billing phase.                                                                                                          | Consider only if useful after required repository items are complete.                       |

## Evidence rules

- Record only work, commands, results, and model attribution that can be supported.
- Mark missing historical model, reasoning-effort, or commit attribution as unavailable; do not infer it.
- Distinguish local/mocked tests, hosted read-only checks, provider test-mode checks, and production actions.
- Never place secrets, customer data, or full payment identifiers in this folder.
