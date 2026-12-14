@AGENTS.md

## Source of truth
PRODUCT_RULES.md is the only authority on business rules. Read docs/2.design before changing the database schema or how modules are split.

## Boundaries (enforced by scripts/check-rules.mjs)
- src/domain: pure logic. No pg, next, email, fs or clock; receives `now: Date` as a parameter.
- src/db: all SQL and transactions, parameterised ($1, $2) only.
- src/services: orchestration (read db -> domain -> write db -> send); `await now()` from @/lib/clock lives here.
- src/app: pages, server actions, route handlers; calls only src/services. Email goes out only via services/messaging.ts.

## Commands
- `npm run verify`: typecheck + check:rules + tests + scenarios.
- `npm run db:migrate`: apply migrations/*.sql (add a new file; never edit an applied one).
- `npm run clock -- show|set|advance|speed|reset`: move app time without a restart.

## Working rules
- Before saying a task is done, run `npm run verify` and paste a summary of the result.
- Never weaken or disable a check to make it pass; if that seems necessary, ask me first.
- If you made a mistake a check could have caught, propose adding that check.
- Money is integer cents (src/domain/money.ts). Irish time helpers live in src/lib/irish-time.ts.
