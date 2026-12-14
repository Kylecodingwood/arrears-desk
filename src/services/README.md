# src/services

Orchestration: `await now()`, read through src/db, decide with src/domain,
write through src/db, then send email. The only layer src/app may call.
Outbound email only through `services/messaging.ts`, which checks eligibility first.
