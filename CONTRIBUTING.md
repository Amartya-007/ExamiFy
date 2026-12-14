# Contributing to ExamiFy

Thank you for your interest in contributing.

## Local Setup

```bash
git clone <repo-url>
cd ExamiFy

# Copy and fill in environment variables
cp .env.example .env.local
cp agent/.env.example agent/.env.local
# Edit both files with your credentials — see docs/operations/ENVIRONMENT_VARIABLES.md

# Install dependencies
npm ci
npm --prefix agent ci

# Apply database migrations
npm run db:push

# Start the development server
npm run dev
```

The agent worker runs separately:

```bash
cd agent && npm run dev
```

## Running Tests

```bash
npm test
```

Tests marked `[postgres]` require a running Postgres instance. All others use in-process PGlite.

## Lint and Type Checking

```bash
npm run lint
npm run typecheck
```

Both must pass with zero warnings before submitting a pull request.

## Submitting a Pull Request

1. Fork the repository and create a branch from `main`.
2. Make your changes and ensure tests, lint, and typecheck all pass.
3. Use the template in `.github/pull_request_template.md` when opening your PR.
4. Describe what problem your change solves and how you tested it.

## Secrets

**Never commit secrets.** `.env.local` and `agent/.env.local` are gitignored. The pre-commit hook
runs a secret scan before every commit. If you accidentally stage a secret, remove it and rotate
the credential immediately.

See [SECURITY.md](SECURITY.md) to report a vulnerability.
