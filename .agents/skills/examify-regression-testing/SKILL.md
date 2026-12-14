---
name: examify-regression-testing
description: Verify Examify behavioral changes through route, SQL, worker and browser regression tests, including accessibility and independent review.
---

# Examify regression testing

1. Use `package.json`, `tests/billing-test-db.ts`, `tests/catalog.ts`, `scripts/check-http.mjs` and `scripts/check-voice.mjs` to select a boundary. Start at the public entry point and identify observable output plus persisted effects.
2. For changed behavior write or identify a failing correct-behavior case, observe the intended failure, make the smallest fix, then rerun. Cover affected prior data, error, concurrency and retry paths. Use the Superpowers TDD workflow when available.
3. Run `npm test` and `npm run typecheck`. Use `npm run lint`, `npm run build` and `npm run agent:build` for affected surfaces. Browser scripts may start servers, use configured accounts or call providers. Inspect the chosen script and isolate the environment first.

Separate browser, SQL and provider evidence as described in `docs/testing/TESTING.md`. Use `scripts/check-public.mjs` through the HTTP harness and `scripts/check-load.mjs` only against a local production build.

## Verification

For UI changes exercise the real route with keyboard only, focus order and return, accessible names, live errors, contrast, zoom and mobile viewport. Record browser and assistive technology used. A passing DOM or unit assertion alone does not prove screen-reader behavior.

## Security and completion

Never point mutation fixtures at production or commit recordings, cookies or raw request logs. Label PGlite, mock, browser and real-provider evidence separately. Use an independent reviewer for security-sensitive changes.

On failure preserve the first failing assertion and fixture, compare with the unchanged revision and report unverified surfaces. Done requires the affected regression to pass, unrelated failures to be identified and any required independent review recorded.
