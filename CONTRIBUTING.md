# Contributing to LOOP

Thanks for helping improve LOOP. Keep changes focused, tested, and small.

## Setup

```bash
cd Loop-App-2-codebase
npm ci
cp .env.example .env.local   # fill in Supabase keys
npm run dev
```

Node.js 22.12+ (CI uses Node 24) and npm 10+ are required.

## Before opening a pull request

Run the same gates CI runs:

```bash
npm run verify:deps
npm run check:secrets
npm run lint
npm run typecheck
npm run test:run
npm run test:coverage
node scripts/run-migrations.js   # apply all migrations to a scratch Postgres 17 (TEST_DATABASE_URL)
npm run test:db                  # live DB contract tests against that scratch database
npm run build
npm run test:e2e
```

CI runs the migration application and `test:db` on every pull request, not only for database changes — a migration that does not apply cleanly from scratch, or a contract test failure, blocks merge. Never point `TEST_DATABASE_URL` at production.

## Rules

- Never commit `.env`, service-role keys, database passwords, or signing keys.
- Add a migration for every schema, policy, grant, or RPC change. Do not edit
  migrations that have already been applied in production.
- Keep RLS enabled on every public table. New tables need explicit policies or
  no client grants at all.
- Pin `search_path` on every `SECURITY DEFINER` function.
- New public mutation routes need a rate limit and a fail-closed secret check.
- Preserve keyboard access: dialogs use `useModalA11y`, inputs need labels.
- Prefer server-side logging via `logger` over empty catch blocks.
- The root `README.md` is the canonical doc; update its counts only after a full measured run. Do not resurrect per-directory READMEs with duplicated claims.

## Commit style

Use conventional prefixes (`fix:`, `feat:`, `chore:`, `docs:`, `test:`,
`security:`) and explain the user-visible impact in the body.
