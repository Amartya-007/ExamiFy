# Audit · 13 December 2026

The [tracker](TRACKER.md) preserves the initial finding, location and priority of each item. Base 068fcfc includes pre-existing working edits to legal, pricing, admin and billing. Review covered App Router, proxy, server actions, worker, auth, RBAC, 20 ordered migrations, baseline SQL, CI, provider boundaries and operational notes. The graph MCP was unavailable. Discovery used targeted source and installed documentation.

- Node 26.7.0 and npm 12.0.2. npm run typecheck, npm run lint, npm run build (8.1 s compilation), npm run agent:build and npm test passed. 114/114 tests took 47.7 s.
- npm run check failed at scripts/check-http.mjs line 61. The no-code callback redirects to the invitation page. The test followed that redirect and expected the old 400 despite receiving 200.
- npm audit reported a critical cross-spawn advisory and low minimatch advisory. npm --prefix agent audit found low minimatch. npm outdated listed 39 web and 7 worker entries. Only Supabase CLI had a newer direct version within the declared range.
- Loopback production build, placeholder Supabase settings. Startup through health 1,210 ms. Static JS 2,559,124 bytes. Four concurrent clients made 100 requests per path with zero unexpected responses. Driver RSS 75–93 MiB. Authenticated data and production hosts excluded.

| Path | Status | Requests/s | p50 ms | p95 ms | p99 ms |
| --- | --- | --- | --- | --- | --- |
| /api/health | 200 | 488 | 7.1 | 17.2 | 21.8 |
| /api/profile | 401 | 439 | 7.8 | 9.9 | 39.4 |
| /api/interviews | 401 | 504 | 6.7 | 11.0 | 26.8 |
| /sign-in | 200 | 156 | 19.2 | 28.0 | 158.5 |
