# Scenarios

End-to-end checks against a real database, e.g. "import the same file twice
creates no duplicates". Each `*.mjs` / `*.ts` / `*.mts` file here is run by
`npm run verify` (through `tsx`) and must exit non-zero on failure.

## Test database

Scenarios use `DATABASE_URL_TEST` only (never `DATABASE_URL`, so they can't
wipe the dev database). Set it up once:

```
createdb arrears_desk_test
# put DATABASE_URL_TEST=postgres://.../arrears_desk_test in .env.local
```

Each scenario starts with `resetDb()` from `_lib/db.ts`. It first applies any
pending migrations to the test database (the same runner as `npm run db:migrate`,
`scripts/migrate-lib.mjs`), so a fresh database or a newly added migration needs
no manual step. Then it empties all business tables in one `TRUNCATE ... RESTART
IDENTITY CASCADE`. Each scenario builds its own data and does not depend on seed data.
Scenarios run one after another, never in parallel. Files in `_lib/` are
helpers, not scenarios.
