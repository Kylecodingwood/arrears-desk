# Coding task list

> **About the "Read" lists.** The "Read" lists in this file are the reading lists given to each coding session at the time. Most of the working notes they point to (`D/`, `R/` and `docs/2.design/frontend/`, `walkthrough.md`) were not committed, so many of those paths do not exist in the repository. They are kept as a record of how the work was split. The code, the tests and `design-check.md` are the source of truth.

> Source: the design in `docs/2.design/` (reviewed; revised on 2026-11-27 after the pre-coding review: D-08, D-09, D-11 to D-15, see `design-check.md`). Each task fits in one session. **Work in the "Execution order" below, not in number order**; start the next task only when `npm run verify` is fully green for the previous one. This file is the plan; what actually happened is in the git history.
> A coding session reads only what is listed under "Read". The "Read" list of every task = **the common list in section 0** + the task's own items.
> Paths are relative to the repository root. `D/` = `docs/2.design/server/`, `R/` = `docs/1.req/`.

---

## Schedule and priorities

Time box: **done by Saturday 22:00** (from 21:00 only write the README). About 19 hours available: Friday 17:30-24:00, Saturday 08:30-21:00 (including 1.5 hours for meals).

- **P0**: the product rules + the end-to-end flows Parts 1 to 3 require. All P0 together is about 18.5 hours.
- **P1**: completeness and experience; only if time allows, in the order listed.
- **P2**: not done; goes into the README "what I would do with more time".

### Execution order (vertical slices)

| Slice | Order | Task | Estimate | Goal |
|---|---|---|---|---|
| A Import | 1 | T01 migrations + constraint tests that carry rules (includes T02's `withTx`, `Result`, timeline) | 1.5h | |
| | 2 | T03 parsing and normalisation | 1.25h | Rule 1 |
| | 3 | T04 reconcile, merge suggestions | 1.25h | Rules 2, 3, 4 |
| | 4 | T05 upload, mapping, preview | 1.25h | |
| | 5 | T06 commit, re-import, skipped-rows download | 1.5h | Rule 3 |
| | 6 | T07 import pages and seed | 1h | Part 1 demonstrable |
| B Owners and sending | 7 | T08 balance, flags, owner data | 1h | Rules 4, 8 |
| | 8 | T09 sending eligibility, recipients, retry, templates | 1h | Rules 5, 6 |
| | 9 | T10 manual send and retry | 1.25h | |
| | 10 | T12 Owner list and Owner page (minimal) | 1.25h | Part 2 demonstrable |
| C Automation MVP | 11 | T15 canvas validation, advancing, window | 1h | Rule 9 |
| | 12 | T16 canvas page and start/stop (minimal) | 1.5h | |
| | 13 | T17 + T18 enrollment, quota, scheduler tick | 1.75h | Rules 8, 9, 10, 14; Part 3 demonstrable |
| D Replies | 14 | T11 webhook, matching, Unmatched (including one real Resend round trip) | 1.25h | Rules 6, 7, 10 |
| E Commitment | 15 | T13 + T14 commitment domain, service, page section | 1.75h | Rules 11 to 16 |
| F Wrap-up | 16 | T21 README | 1h | |
| P1 | 17 | T19 automation status details on the Owner page; T20 remaining `it.todo` and walkthrough | | |
| Removed | | ~~T22~~ merged into T11; ~~T23~~ deleted (design decisions go into the README) | | |

### Timetable and checkpoints

| Time | Do | Checkpoint (if missed, apply the cut on the right) |
|---|---|---|
| Fri 17:30-19:00 | T01 | |
| 19:00-21:30 | T03, T04 | |
| 21:30-23:45 | T05, (start) T06 | **T05 not finished at 23:45** -> cut P1-A on Saturday |
| Sat 08:30-11:00 | T06, T07 | **import pages cannot be walked through at 11:00** -> cut P1-A, P1-B |
| 11:00-14:30 | T08, T09, T10 (lunch 12:30-13:00) | |
| 14:30-15:45 | T12 | **Owner page cannot send at 15:45** -> cut P1-C |
| 15:45-19:00 | T15, T16, T17+T18 | **automation cannot send its first email at 19:00** -> canvas uses "click to add" instead of drag, cut P1-D |
| 19:00-19:30 | Dinner | |
| 19:30-20:45 | T11 | |
| 20:45-21:00 | T13+T14, only domain + record + confirmation email | **at 21:00 stop wherever you are and write the README**; what is unfinished goes into "more time" |
| 21:00-22:00 | T21 README | |

> The estimates already exceed the available time by about 0.5 to 1 hour, so the page section and the missed scenario of T13+T14 are the first to be squeezed. If Friday night runs ahead, do T13 (pure domain, depends on nothing beyond T08) on Friday.

### What to cut when behind (in this order)

| ID | What is cut | Effect |
|---|---|---|
| P1-A | Merging between already-existing Owners (keep only merging in the preview); the TBD-10 contact-conflict decision (take the file value and flag it in the preview); the "notes that cannot be attributed" part of `notesFromSkippedRows` | State in the README |
| P1-B | Import history list, "this file was already imported" hint on upload, the `cancelBatch` page button | No rule affected |
| P1-C | Owner list filters (keep search and sorting by balance), timeline filters, template preview with real data | Part 2 experience |
| P1-D | Dragging on the canvas (use click to add), template preview on Send steps, copy as draft, `automation-concurrent.ts` | Part 3 experience |
| P1-E | Undoing a paid mark on an instalment, staff cancelling a commitment | Rules 11 to 16 unaffected |
| P2 | `import-concurrent.ts`, email masking in `log.ts`, optional items such as Settings / Dashboard, Stripe, sign-in | Goes into the README |

**Never cut**: the tests for rules 1, 5, 7, 8, 9, 13, 15, 16; webhook redelivery de-duplication; automated emails never repeating (`message_one_per_step_uq` + quota table); continuing after a restart; the README clock instructions.

---

## 0. Common list for all tasks

### 0.1 Common "Read"

| File | Scope |
|---|---|
| `CLAUDE.md`, `AGENTS.md` | Whole file (layering, commands, working rules) |
| `PRODUCT_RULES.md` | The rule numbers relevant to the task (listed in the task); the final "Testing time rules" section |
| `D/delta.md` | Sections 1, 2 (layering, code file mapping); section 4 (cross-cutting conventions: time, transactions, idempotency keys, retry, logging, error returns, demo data) |
| `D/platform/platform-model/delta.md` | Section 0 (database-wide modelling conventions) |
| `docs/2.design/design-check.md` | The decision records in section 2 that the task lists |

### 0.2 Common "Definition of done"

- The unit tests (`tests/**`) and scenario scripts (`scripts/scenarios/*.ts`) listed by the task exist and pass.
- The `it.todo` entries in `tests/rules/product-rules.test.ts` that this task owns are turned into real tests (or into references to the assertions of the matching scenario); they are not deleted.
- `npm run verify` is fully green (typecheck, check:rules, test, scenarios); paste a summary at the end of the session.
- Do not modify `src/lib/email.ts`; do not modify migrations that have already run; do not weaken any check.
- Scenario scripts connect to `DATABASE_URL_TEST`, run `TRUNCATE ... RESTART IDENTITY CASCADE` on all business tables before starting, create their own data, do not depend on the seed, and run serially (D-13).

---

## T01 Migrations and negative constraint tests [P0, 1.5h, includes T02]

- **Depends on**: none
- **Read**
  - `D/platform/platform-model/delta.md` in full (section 0 conventions, section 4 triggers, section 5 migration order)
  - `D/import/import-model/delta.md`, `D/ledger/ledger-model/delta.md`, `D/commitment/commitment-model/delta.md`, `D/automation/automation-model/delta.md`, `D/messaging/messaging-model/delta.md` in full
  - `design-check.md` D-03 to D-15; section 1 of each domain's `delta-check.md` (constraint coverage table, used to check where the 14 constraints come from)
  - `migrations/001_app_clock.sql`, `scripts/migrate.mjs`, `scripts/verify.mjs`, `scripts/check-rules.mjs`, `tests/rules/check-rules.test.ts`, `scripts/scenarios/README.md`
  - T02's "Read" list (this task also completes T02)
- **Write**
  - `migrations/002_platform_guards.sql` ... `migrations/009_timeline.sql` (per section 5 of platform-model; there is no scheduler lease table, no materialised step or edge tables and no instalment allocation table; no foreign key is deferrable)
  - `scripts/scenarios/_lib/db.ts`: reads `DATABASE_URL_TEST` (fails immediately if unset, never falls back to `DATABASE_URL`); `resetDb()` uses one `TRUNCATE <all business tables> RESTART IDENTITY CASCADE` (table names read from `pg_tables`, excluding `app_clock` and the migrations table); `expectConstraint(promise, name)` asserts the `constraint` field of the pg error equals name
  - `scripts/scenarios/constraints.ts`
  - New rule i in `scripts/check-rules.mjs`; positive and negative cases in `tests/rules/check-rules.test.ts`
  - `.env.example` gets `DATABASE_URL_TEST=`; `scripts/scenarios/README.md` states `createdb arrears_desk_test` and `DATABASE_URL=$DATABASE_URL_TEST npm run db:migrate`
- **Definition of done**
  - `npm run db:migrate` succeeds on an empty database and does nothing the second time; same for the test database.
  - `constraints.ts` **tests only the 14 below**, one violating write each, asserting the constraint name; `resetDb()` before each:

    | # | Constraint | Violating write | Rule |
    |---|---|---|---|
    | 1 | `receivable_client_demand_ref_uq` | Insert a second row with the same Client and Demand Ref | 3 |
    | 2 | `unit_client_unit_ref_uq` | Insert a second row with the same Client and Unit Ref | 3 |
    | 3 | `unit_ownership_one_current_uq` | A second current relationship for the same Unit and Owner | 3 |
    | 4 | `import_batch_mapping_ck` | Set status to `mapped` while `date_format` is empty | 1 |
    | 5 | `import_row_skip_ck` | `outcome = 'skipped'` and `skip_reasons = '[]'` | 1 |
    | 6 | `owner_dnc_source_ck` | `dnc = true, dnc_source = 'note', dnc_note = null` | 4 |
    | 7 | `receivable_disputed_ck` | `disputed = true` without a source | 4 |
    | 8 | `commitment_one_active_per_client_uq` | A second active commitment for the same Owner and Client | 13 |
    | 9 | `commitment_receivable_receivable_fk` | Cover a Receivable of another Client | 11 |
    | 10 | `commitment_receivable_one_active_uq` | Two active commitments cover the same Receivable; after changing the first to broken the insert succeeds (verifies the status cascade) | 13, 15 |
    | 11 | `instalment_seq_ck` | `seq = 13` | 11 |
    | 12 | `automation_daily_quota_pkey` + `automation_daily_quota_message_fk` | A second row for the same `(owner_id, irish_date)`; a reference to a manual email | 9 |
    | 13 | `message_one_per_step_uq` | A second non-cancelled email for the same enrollment and step; succeeds after the first is set to cancelled | Automated emails are not resent |
    | 14 | `inbound_email_pkey` + `message_inbound_email_uq` | A second insert with the same `provider_email_id`; two messages referencing the same incoming email | 7 |

    Also: `forbid_update_delete` rejects one update and one delete on each of the three append-only tables (`timeline_event`, `inbound_email`, `send_attempt`); after `resetDb()` the three tables are empty (proving TRUNCATE is not blocked).
  - Rule i: check:rules fails when a migration has `default now()` on a column that is not `*_real_at`; the test has one positive and two negative cases.
  - The migrations contain no data inserts.
  - T02's definition of done (`log.test.ts` was lowered to P2 and not done).

## T02 Platform foundation: transactions, Result, timeline [P0, merged into T01]

- **Depends on**: T01
- **Read**
  - `D/platform/platform-crud/delta.md` section 1 (`appendTimeline`, `listTimelineForOwner`), section 2 (`TimelineType` list)
  - `D/platform/platform-model/delta.md` section 2 (`timeline_event`)
  - `D/ledger/ledger-model/delta.md`, `owner.merged_into_owner_id` (reading along the merge chain)
  - `design-check.md` D-05, D-07, D-08
  - `src/lib/db.ts`, `src/lib/clock.ts`, `src/lib/irish-time.ts`, `src/db/clock.ts`
- **Write**
  - `src/db/tx.ts` (`withTx`, `ConflictError`, `expectOneRow`)
  - `src/lib/result.ts` (`Result<T>`, `ok`, `fail`)
  - `src/lib/log.ts` (JSON lines; email masking is P2)
  - `src/domain/timeline.ts` (type list, `describe`)
  - `src/db/timeline.ts`, `src/services/timeline.ts`
  - `tests/domain/timeline.test.ts`, `tests/lib/log.test.ts`
- **Definition of done**
  - `timeline.test.ts`: every `TimelineType` has a `describe` text; an unknown type is a typecheck error.
  - `log.test.ts` (not done, P2): output is single-line JSON with `virtualNow` and `realNow`; `kate@example.com` is masked as `k***@example.com`.
  - `withTx`: rolls back when the callback throws (verified by a small scenario `scripts/scenarios/platform-tx.ts`: write one timeline row, then throw, and the table has no rows).

## T03 Import domain: parsing and normalisation [P0, 1.25h]

- **Depends on**: T02
- **Read**
  - `PRODUCT_RULES.md` rules 1, 2
  - `R/import/usecase-desc.md` UC-IMP-01, 02, 03 (including "per-row rules" and "cross-row rules"), 05, 06; the "acceptance checklist"
  - `R/requirements.md` section 4.2 (data observations), section 11 TBD-01, 09, 10, 13
  - `D/import/import-crud/delta.md` section 4, `parse.ts`, `normalize.ts`, `notes.ts`
  - `src/domain/money.ts`
  - `data/owners-and-receivables.csv`, `data/owners-and-receivables-update.csv` (all rows)
- **Write**
  - `src/domain/parse.ts`, `src/domain/normalize.ts`, `src/domain/notes.ts`
  - `tests/domain/parse.test.ts`, `tests/domain/normalize.test.ts`, `tests/domain/notes.test.ts`
- **Definition of done**
  - `parse.test.ts`: one example of every amount and date notation that appears in the two files; `1.340,00` and `10/01/2026` (date format not confirmed) both return a skip reason rather than a value.
  - `normalize.test.ts`: case, leading/trailing/repeated whitespace, accents, and `Harbourview` / `Harbour View` produce the same key; the decision whether an email is usable.
  - `notes.test.ts`: recognising do-not-contact, deceased, sold and disputed notes; notes that are not recognised keep their original text.
  - product-rules: the rule 1 todo becomes a real test.

## T04 Import domain: reconcile, merge suggestions, batch state [P0, 1.25h; `notesFromSkippedRows` is P1-A]

- **Depends on**: T03
- **Read**
  - `PRODUCT_RULES.md` rules 2, 3, 4
  - `R/import/usecase-desc.md` UC-IMP-04, 07 to 11
  - `R/import/workflow-desc.md` in full
  - `R/requirements.md` section 11 TBD-01, 02, 06, 07, 08, 11, 12, 14, 15
  - `D/import/import-crud/delta.md` section 2 (Preview structure), section 4 (`reconcile.ts`, `merge.ts`, `importBatch.ts`, `notesFromSkippedRows`)
  - `D/import/import-workflow-reconcile/delta.md` in full
  - `D/import/delta-check.md`, `D/ledger/delta-check.md` section 2
  - `design-check.md` section 1 (TBD-08), D-08, D-10
- **Write**
  - `src/domain/reconcile.ts`, `src/domain/merge.ts`, `src/domain/importBatch.ts`
  - `tests/domain/reconcile.test.ts`, `tests/domain/merge.test.ts`
- **Definition of done**
  - `reconcile.test.ts`: TBD-08 missing-Unit scope (a file with only one Client does not list another Client's Units as missing; Units on skipped rows do not count as missing); TBD-01 a vanished note does not clear the flag, and after staff clear it an unchanged note text is not re-applied; TBD-14 a Demand Ref that appears under another Unit is skipped; do-not-contact / deceased notes on skipped rows still apply to the Owner, and when the Owner cannot be identified they go into "notes that cannot be attributed"; fields staff changed are kept when the file has not changed (UC-IMP-09).
  - `merge.test.ts`: Úna Daly and Liam Gallagher share an email and produce no suggestion (rule 2; the database no longer backstops this, D-15); the same name key on different Units produces a suggestion; the same name key on the same Unit is treated as one person and produces no suggestion; unordered pairs are de-duplicated; a person on 3 Units is shown as one group in the preview.
  - product-rules: the rule 2 and 4 todos become real tests.

## T05 Import service: upload, mapping, preview, decisions [P0, 1.25h]

- **Depends on**: T04
- **Read**
  - `D/import/import-model/delta.md` in full
  - `D/import/import-crud/delta.md` sections 1, 2, 5
  - `D/import/import-workflow-batch/delta.md` in full
  - `D/ledger/ledger-crud/delta.md` section 3 (read-only functions such as `snapshotForReconcile`)
  - `R/import/usecase-desc.md` UC-IMP-01 to 06, 09 to 11
- **Write**
  - `src/db/import.ts`, `src/db/ledger.ts` (only read functions in this task)
  - `src/services/import.ts`: `uploadBatch`, `getMappingStep`, `saveMapping`, `previewBatch`, `saveDecision`, `decideMergeSuggestion`, `cancelBatch`, `listBatches`
  - `scripts/scenarios/import-preview.ts`
- **Definition of done**
  - `import-preview.ts`: upload the original file -> `saveMapping` returns `date_format_required` when no date format is chosen -> preview after choosing DD/MM/YYYY; the counts, Clients that will be created, skipped rows and reasons, owners with no usable email, merge suggestions and decisions needed match the "acceptance checklist" in `R/import/usecase-desc.md`; after `cancelBatch` the status is cancelled and `saveDecision` returns `batch_not_editable`.

## T06 Import service: commit, re-import, merging Owners, skipped-rows download [P0, 1.5h]

- **Depends on**: T05
- **Read**
  - `D/import/import-crud/delta.md` section 1 (`commitBatch`, `skippedRowsCsv`), section 3 (order inside the commitBatch transaction)
  - `D/ledger/ledger-model/delta.md` in full; `D/ledger/ledger-crud/delta.md` section 3
  - `D/import/delta-check.md`, `D/ledger/delta-check.md` section 2
  - `D/platform/platform-model/delta.md` section 0.6 (merging Owners, simplified); `design-check.md` D-08
  - `R/import/usecase-desc.md` UC-IMP-04, 07, 08, 09, 10, 11, 12
  - `design-check.md` D-08
- **Write**
  - `src/services/import.ts`: `commitBatch`, `skippedRowsCsv`
  - `src/db/ledger.ts`, `src/db/owners.ts`: write functions (upsert, ownership, override, merge rewrite)
  - `scripts/scenarios/import-twice.ts`, `import-update.ts`, `import-decisions.ts`, `owner-merge.ts` (`import-concurrent.ts` is P2)
- **Definition of done**
  - `import-twice.ts`: importing the same file twice leaves the second run entirely unchanged, and the row counts of `client`, `development`, `unit`, **`owner`**, `unit_ownership` and `receivable` do not change (an Owner has no database identity key, so this is the only guarantee); `saveDecision` fails after the commit.
  - `import-update.ts`: import the update file after the original file and assert the corrected rows, new payments, change of Owner, missing Unit (choose archive) and email change; an email staff changed is kept when the file has not changed (UC-IMP-09, TBD-02, 06, 11).
  - `import-decisions.ts`: `commitBatch` returns a failure while RI-N06 has no choice.
  - `owner-merge.ts`: confirming a merge in the preview -> after commit there is only one Owner; (P1-A) after two existing Owners are merged, the UnitOwnership rows are rewritten to the surviving one and the timeline reads both people's events along the merge chain; when the absorbed Owner has messages the preview shows "cannot merge yet" with the reason.
  - `skippedRowsCsv` outputs every skipped row plus a reason column (asserted in `import-twice.ts`).
  - product-rules: the rule 3 todo becomes a real test.

## T07 Import pages and demo data [P0, 1h]

- **Depends on**: T06
- **Read**
  - `D/import/import-api/delta.md` in full
  - `docs/2.design/frontend/pages.md` sections 1, 2, 3, 5, 6 (import-related rows)
  - `R/import/usecase-desc.md` UC-IMP-01 to 12
  - `node_modules/next/dist/docs/01-app/01-getting-started/07-mutating-data.md`, `01-app/02-guides/forms.md`, `01-app/02-guides/server-actions.md`, `01-app/01-getting-started/15-route-handlers.md`, `01-app/03-api-reference/03-file-conventions/dynamic-routes.md`, `01-app/03-api-reference/04-functions/redirect.md`, `revalidatePath.md`
  - `src/lib/nav.ts`, the existing files under `src/app/import/`, the listing of `src/components/ui/`
- **Write**
  - `src/app/import/page.tsx`, `src/app/import/actions.ts`, `src/app/import/[batchId]/page.tsx`, `[batchId]/mapping/page.tsx`, `[batchId]/preview/page.tsx`
  - `src/app/api/import/[batchId]/skipped/route.ts`
  - `scripts/seed-demo.ts`; `seed:demo` added to `package.json`
- **Definition of done**
  - `npm run seed:demo` runs upload -> mapping -> preview -> commit on an empty database, using the explicit choices written in the script for the date format and the decisions needed; running it again changes nothing. (Later fixes made the seed never guess a decision and leave merges to staff; see README section 1.)
  - Manual walkthrough: after `npm run dev`, complete UC-IMP-01 to 12 with the two CSVs; put screenshots or a description at the end of the session.
  - check:rules passes (app only calls services).

## T08 Owner ledger: balance, flags, Owner list and Owner page data [P0, 1h]

- **Depends on**: T06
- **Read**
  - `PRODUCT_RULES.md` rules 4, 5, 8, 14
  - `R/owner/usecase-desc.md` section 0.1 (balance), UC-OWN-01 to 04, 09 to 12
  - `R/requirements.md` section 11 TBD-05, 15, 16, 22, 27
  - `D/ledger/ledger-crud/delta.md` in full; `D/ledger/ledger-model/delta.md` for `owner` and `field_override`
  - `D/ledger/delta-check.md` section 2
  - `src/services/timeline.ts`
- **Write**
  - `src/domain/balance.ts`, `src/domain/overrides.ts`
  - `src/services/owners.ts`: `listOwners`, `getOwnerPage` (the conversation, commitment and enrollment sections first return empty arrays, with the structure from ledger-crud), `updateContact`, `setDisputed`, `setDoNotContact`, `pauseAutomations`, `resumeAutomations`
  - `tests/domain/balance.test.ts`, `tests/domain/overrides.test.ts`, `scripts/scenarios/owner-flags.ts`
- **Definition of done**
  - `balance.test.ts`: Orla McCarthy's balance is negative (D-1112, D-1119); archived, disputed, not yet due (chaseable on the due date itself, TBD-27), sold, and covered by an active commitment are all excluded from the chaseable balance; **covered by a completed commitment is excluded while outstanding has not dropped below what was recorded, and counts again once outstanding drops (TBD-18 revised, D-12)**; separate per Client, no netting across Clients; the list sorts by the sum of positive balances (TBD-16).
  - `owner-flags.ts`: setting and clearing do-not-contact, pause and dispute all write to the timeline; `resumeAutomations` on a deceased Owner is refused; `updateContact` writes a field_override, and importing the same file again keeps the change.
  - product-rules: the "balance <= 0, disputed, not yet due" part of rule 8 becomes real tests.

## T09 messaging domain: eligibility, recipients, matching, retry, templates [P0, 1h]

- **Depends on**: T08
- **Read**
  - `PRODUCT_RULES.md` rules 5, 6, 7, 8, 10
  - `R/owner/usecase-desc.md` section 0.2 (template placeholders), UC-OWN-05 to 08
  - `R/owner/workflow-desc.md` sections 1, 2
  - `R/requirements.md` section 7.2; section 11 TBD-03, 21, 30, 32
  - `D/messaging/messaging-crud/delta.md` section 2
  - `D/messaging/delta-check.md` section 2
  - `D/automation/automation-model/delta.md` the last item of section 5 (window and date rule for retrying automated emails, D-11 revised); `D/delta.md` section 4.4
  - `src/lib/templates.ts`, `templates/*.md`, `src/lib/email.ts` (read only; see the top comment and `EmailProviderError`)
- **Write**
  - `src/domain/eligibility.ts`, `recipients.ts`, `inbound.ts`, `retry.ts`, `templates.ts`
  - the matching `tests/domain/*.test.ts`
- **Definition of done**
  - `eligibility.test.ts`: do-not-contact blocks every kind; paused and stopped-by-reply block only automation; a merged Owner is blocked for everything.
  - `recipients.test.ts`: HA-A04 has two people and one has no email, so only one is sent to and the reason is given.
  - `inbound.test.ts`: reply token first; `In-Reply-To` second; Úna Daly and Liam Gallagher sharing an email go to Unmatched (`sender_shared_by_owners`).
  - `retry.test.ts`: back-off of 1, 5, 15, 60 minutes; `max_attempts` after the 5th attempt; a non-retryable error goes straight to `permanent`; **automated email: if the next retry time is after 20:00, on a Sunday, or not on the quota date -> `retry_outside_window` (no retry), while a manual email is retried at the same moment as usual (rule 9, D-11 revised)**.
  - `templates.test.ts`: the four templates render; a missing value reports the placeholder name; using `commitment_schedule` in an automation is an error.
  - product-rules: the rule 5 and 6 todos become real tests.

## T10 Sending service: manual send, sending, retry [P0, 1.25h]

- **Depends on**: T09
- **Read**
  - `D/messaging/messaging-model/delta.md` sections 2, 3
  - `D/messaging/messaging-crud/delta.md` section 1 (`previewManualSend`, `sendManual`, `attemptSend`, `processRetries`, `retryFailed`, `markFailed`, `cancelMessage`, `getConversation`), section 3
  - `D/messaging/messaging-workflow-send/delta.md` in full
  - `R/owner/usecase-desc.md` UC-OWN-05, 06
  - `src/lib/email.ts` (read only)
- **Write**
  - `src/db/messaging.ts` (sending part), `src/services/messaging.ts` (the same functions)
  - `scripts/scenarios/manual-send.ts`, `scripts/scenarios/send-retry.ts`
- **Definition of done**
  - `manual-send.ts`: sending twice with the same `sendGroupId` produces only one email (one file in `.mailbox/outbox/`); a do-not-contact Owner returns `owner_dnc`; co-owners each get one email, each in their own conversation; a manual send on Sunday 22:00 goes out immediately and does not use quota.
  - `send-retry.ts` (manual part): use injectable failure so `sendEmail` fails and then succeeds, with the same idempotency key, two send_attempt rows and the message finally sent; setting the Owner to do-not-contact before a retry makes the email cancelled; a non-retryable error -> failed, and `retryFailed` makes it sent. (The confirmation step for late retries was removed, D-14: a manual retry more than 24 hours after the first attempt simply resends with the same idempotency key and records it on the timeline.)
  - Simulate a crash between transaction A and B (do not call sendEmail after A commits); `processRetries` sends it with the same key.

## T11 Inbound: webhook, matching, attaching Unmatched replies [P0, 1.25h; includes the former T22]

- **Depends on**: T10
- **Read**
  - `PRODUCT_RULES.md` rules 6, 7, 10
  - `D/messaging/messaging-model/delta.md` sections 1, 2 (including "webhook processing order")
  - `D/messaging/messaging-crud/delta.md` section 1 (`recordInbound`, `listUnmatched`, `attachUnmatched`)
  - `D/messaging/messaging-workflow-receive/delta.md` in full; `D/messaging/messaging-api/delta.md` section 3
  - `R/owner/usecase-desc.md` UC-OWN-07, 08; `R/requirements.md` section 7.4
  - `src/app/api/webhooks/resend/route.ts` (existing draft), `scripts/simulate-reply.mjs`
  - `node_modules/next/dist/docs/01-app/01-getting-started/15-route-handlers.md`, `01-app/03-api-reference/03-file-conventions/route.md`
- **Write**
  - `src/app/api/webhooks/resend/route.ts`, `src/services/messaging.ts` (inbound part), `src/db/messaging.ts` (inbound part)
  - `scripts/scenarios/inbound-webhook.ts`
- **Definition of done**
  - `inbound-webhook.ts`: a wrong signature returns 401 and stores nothing; the same event delivered twice gives only one inbound_email and one message; right after delivery it can be read in the Owner's conversation; an incoming email from a shared address goes to Unmatched; two concurrent `attachUnmatched` calls to two Owners succeed only once (`already_attached`); after a reply or an attach the Owner's `stopped_by_reply_*` is set.
  - `inbound-webhook.ts` also asserts: simulate "inbound_email exists but message was not written" (insert only the inbound_email first), deliver once more, and the message is filled in and there is only one.
  - Manual: `npm run email:simulate-reply -- --deliveries 2` produces only one reply.
  - **Manual (real Resend, the user sets up `.env.local` and a tunnel)**: send one email to an Owner, reply from a mail client, and the reply appears in the same conversation of that Owner, once. Put one sentence about the result at the end of the session (no secrets, emails masked).
  - product-rules: the "reply stops automation" part of rules 7 and 10 becomes real tests (the enrollment part is added in T18).

## T12 Owner pages and Unmatched page [P0 minimal, 1.25h; filters etc. are P1-C]

- **Depends on**: T11
- **Read**
  - `D/ledger/ledger-api/delta.md`, `D/messaging/messaging-api/delta.md` in full
  - `docs/2.design/frontend/pages.md` in full
  - `R/owner/usecase-desc.md` UC-OWN-01 to 12
  - The brief's "Part 2: Owners"
  - The Next.js docs listed in T07
- **Write**
  - `src/app/owners/page.tsx`, `src/app/owners/[ownerId]/page.tsx`, `src/app/owners/[ownerId]/actions.ts`, `src/app/owners/unmatched/page.tsx`, `src/app/owners/unmatched/actions.ts`, and the `src/components/owners/*` that are needed
- **Definition of done**
  - Manual walkthrough of UC-OWN-01 to 12: search, sort by balance and by last incoming email, filter by status and by missing contact details; Owner page header badges, balance per Client, Receivable detail (including days overdue), conversation, timeline; sending, retrying a failure, and sending to a do-not-contact Owner being refused with the reason shown; a reply from `simulate-reply` appears on the page within a minute.
  - The send form contains a hidden `sendGroupId`, so a double click sends only one email.
  - **The Owner page refreshes itself every 10 seconds** (a client component calls `router.refresh()` on a timer, paused when the page is not in the foreground), so a reply from `simulate-reply` appears within a minute without a manual refresh (rule 7).
  - Unmatched page (minimal): list + choose an Owner to attach to (required by rule 7, not optional).

## T13 commitment domain [P0, 0.5h; do early if Friday runs ahead]

- **Depends on**: T08
- **Read**
  - `PRODUCT_RULES.md` rules 11 to 16
  - `R/owner/usecase-desc.md` UC-OWN-13, 14, 15; `R/owner/workflow-desc.md` section 3
  - `R/requirements.md` section 11 TBD-17, 18, 19, 20
  - `D/commitment/commitment-crud/delta.md` section 2; `D/commitment/commitment-workflow-lifecycle/delta.md`
  - `D/commitment/delta-check.md` section 2
- **Write**
  - `src/domain/commitment.ts`, `tests/domain/commitment.test.ts`
- **Definition of done**
  - `validatePlan`: a first instalment dated today or yesterday is rejected; day 30 passes and day 31 is rejected; out-of-order and identical dates are rejected; a total equal to outstanding passes and 1 cent over is rejected; 13 instalments are rejected; `single` with more than 1 instalment is rejected.
  - `missedInstalments`: due 03-02 is not missed at 03-05 23:59 and is missed at 03-06 00:00 (Irish time, including the week of the daylight-saving change).
  - `nextStatus`: marking paid after broken stays broken; undoing a paid mark on a completed commitment returns it to active (P1-E).
  - Do not write `allocate` (D-12: marking paid does not change the Receivable's Paid).
  - product-rules: rules 11, 12, 13 (domain part) and 15 become real tests.

## T14 commitment service and the commitment section of the Owner page [P0, 1.25h]

- **Depends on**: T12, T13
- **Read**
  - `D/commitment/commitment-model/delta.md` in full
  - `D/commitment/commitment-crud/delta.md` sections 1, 3; `D/commitment/commitment-api/delta.md`
  - `D/messaging/messaging-crud/delta.md` for `sendCommitmentConfirmation`
  - `R/owner/usecase-desc.md` UC-OWN-13 to 15
  - `docs/2.design/frontend/pages.md` section 4
- **Write**
  - `src/db/commitment.ts`, `src/services/commitment.ts`, `src/services/messaging.ts` (`sendCommitmentConfirmation`)
  - `src/app/owners/[ownerId]/actions.ts` (commitment part), the commitment section components of the Owner page
  - `scripts/scenarios/commitment.ts`, `scripts/scenarios/commitment-missed.ts`
- **Definition of done**
  - `commitment.ts`: after recording, co-owners each receive a confirmation email that does not use quota; a do-not-contact Owner's commitment is recorded but nothing is sent, and that Owner's timeline has `commitment.confirmation_skipped` (`reason = 'dnc'`); a second active commitment for the same Client returns `commitment_active_exists`; co-owners covering the same Receivable returns `receivable_already_committed`; marking paid changes only the instalment, **the Receivable's Paid is unchanged**, and a double click does not duplicate it; all instalments paid -> completed, and that Owner's chaseable balance no longer includes those Receivables (D-12).
  - `commitment-missed.ts`: use `setNow` to advance to day 4 at 00:00 and call `sweepMissed`; the instalment is missed, the commitment is broken and the timeline has entries.
  - product-rules: the rule 13 and 16 todos become real tests.

## T15 automation domain: canvas, advancing, window [P0, 1h]

- **Depends on**: T09
- **Read**
  - `PRODUCT_RULES.md` rules 8, 9, 10, 14
  - `R/automation/usecase-desc.md` section 0, UC-AUT-01, 03, 06, 07
  - `R/automation/workflow-desc.md` sections 1, 2
  - `R/requirements.md` section 11 TBD-24, 25, 28, 29, 33
  - `D/automation/automation-crud/delta.md` section 2; `D/automation/automation-model/delta.md` section 1 and the note that "sections 2 to 3 were removed"; `design-check.md` D-09
  - `D/automation/delta-check.md` section 2
  - `src/lib/irish-time.ts`, `tests/lib/irish-time.test.ts`
- **Write**
  - `src/domain/canvas.ts`, `src/domain/enrollment.ts`, `src/domain/schedule.ts`
  - `tests/domain/canvas.test.ts`, `enrollment.test.ts`, `schedule.test.ts`
- **Definition of done**
  - `canvas.test.ts`: a cycle, an isolated node, a dead end, a Branch with only one exit connected, two Starts, a Send without a subject, and a Send using `commitment_schedule` all produce errors with a readable correction note; for a valid canvas, the graph produced by `toGraph` has exactly one line per exit, both Branch exits, and only one Start (rules once guaranteed by constraints on the materialised step and edge tables and now guaranteed only here, D-09); a Wait of minutes <= 0, an unknown Branch question and an empty Send are all errors.
  - `schedule.test.ts`: Saturday 19:59 is inside the window and 20:00 is deferred to Monday 08:00; nothing is sent all day Sunday; 2026-03-28 20:00 -> 2026-03-30 08:00 IST (07:00Z); `nextDayWindowStart` from Saturday -> Monday.
  - `enrollment.test.ts`: a Wait end time is not extended by held, and when resumed after it has expired it advances immediately (TBD-24); the three Branch questions (a balance of exactly EUR 1,000.00 is "no", and it uses balance, not chaseable balance); an ended enrollment is not revived.
  - product-rules: the window part of rule 9 becomes real tests.

## T16 automation service: drafts, validation, start/stop, and canvas page [P0 minimal, 1.5h; dragging, template preview and copy as draft are P1-D]

- **Depends on**: T15, T12
- **Read**
  - `D/automation/automation-model/delta.md` section 1 (including `graph`, `automation_graph_ck`) and the note that "sections 2 to 3 were removed"
  - `D/automation/automation-crud/delta.md` sections 1.1, 3; `D/automation/automation-api/delta.md` in full
  - `R/automation/usecase-desc.md` UC-AUT-01 to 04
  - `R/requirements.md` section 11 TBD-25, 26, 30
  - `design-check.md` D-09
  - `docs/2.design/frontend/pages.md` automation-related rows
  - React Flow: the usage behind the three React Flow examples the brief pointed to (drag and drop, custom nodes, save and restore); the type definitions in `node_modules/@xyflow/react`
  - The Next.js docs listed in T07
- **Write**
  - `src/db/automation.ts` (automation part), `src/services/automation.ts` (section 1.1 functions)
  - `src/app/automations/page.tsx`, `actions.ts`, `[automationId]/page.tsx`, `[automationId]/actions.ts`, `src/components/automations/*`
  - `scripts/scenarios/automation-stop.ts` (start/stop part)
- **Definition of done**
  - `automation-stop.ts`: saving the canvas after turning on returns `not_draft`; an automation that fails validation cannot be turned on; `graph` is non-empty after turning on; turning on again after stopping fails; (P1-D) copy as draft produces a new row with the correct `copied_from_id`.
  - Manual walkthrough of UC-AUT-01 to 04: drag the three kinds of step, connect lines, edit a template and preview it with a real Owner, validation messages, and the canvas is identical after reloading.

## T17 enrollment: joining, advancing, quota, re-evaluation [P0, 1.75h together with T18]

- **Depends on**: T16, T10 (T11 and T14 come after it: each of those tasks is responsible for calling `reevaluateOwner` in `recordInbound` / `attachUnmatched` and `recordCommitment`; the Branch questions "replied?" and "has a commitment?" query the tables directly, and this task covers them with test data inserted directly)
- **Read**
  - `D/automation/automation-model/delta.md` sections 4, 5
  - `D/automation/automation-crud/delta.md` section 1.2; `D/automation/automation-workflow-enrollment/delta.md` in full
  - `D/messaging/messaging-crud/delta.md` for `sendAutomationStep`, `markFailed`, `cancelMessage`, `retryFailed`
  - `R/automation/usecase-desc.md` UC-AUT-05 to 09, 11; `R/automation/workflow-desc.md` in full
  - `R/requirements.md` section 11 TBD-04, 05, 23, 29, 31
  - `design-check.md` section 1, D-01, D-11
  - `D/automation/delta-check.md` section 2
- **Write**
  - `src/services/automation.ts` (section 1.2 functions), `src/services/messaging.ts` (`sendAutomationStep`), `src/db/automation.ts`, `src/db/messaging.ts` (quota functions)
  - Wire `reevaluateOwner` into `services/owners.ts` and `import.ts` (the inbound part of `messaging.ts` is wired in T11, `commitment.ts` in T14)
  - `scripts/scenarios/automation-enroll.ts`, `automation-window.ts`, `automation-quota.ts`, `automation-hold.ts`, `automation-concurrent.ts` (P1-D, not written); `send-retry.ts` gets the automated-email part; `automation-stop.ts` gets "turning off cancels all in-progress enrollments"
- **Definition of done**
  - `automation-enroll.ts`: co-owners join together by default and share a `join_group_id`; someone already in is skipped with a reason; a merged Owner and a non-live automation cannot be joined.
  - `automation-window.ts`: `setNow` to Saturday 20:00, and the Send is deferred to Monday 08:00; after advancing the clock it is sent.
  - `automation-quota.ts`: the same Owner reaches a Send in two automations on the same day, only one email is sent, and the other is deferred with `daily_cap` to 08:00 on the next allowed day; after failed the quota row is deleted; throughout, the number of sending + sent automated emails equals the number of quota rows.
  - `automation-hold.ts`: do-not-contact, paused, deceased, replied, chaseable balance <= 0, and active commitment covering the whole debt all lead to held with a reason; after release it continues from the current step.
  - (P1-D, not done) `automation-concurrent.ts`: two workers run the same batch of enrollments concurrently and each step has only one email.
  - `send-retry.ts`: after an automated email fails the enrollment is failed, `retryEnrollment` resends the same email (does not create a new message), `skipFailedStep` moves past it; **a first failure at 19:30 with back-off to 20:30 is not retried: the email is failed, the quota row is deleted and the enrollment is failed (rule 9)**.
  - product-rules: the rule 8, 9 (quota), 10 and 14 todos become real tests.

## T18 Scheduler: tick, mutual exclusion, recovery after restart [P0, merged into T17]

- **Depends on**: T17
- **Read**
  - `D/platform/platform-crud/delta.md` in full; `D/platform/platform-api/delta.md`; `D/platform/platform-workflow-tick/delta.md`
  - `D/platform/platform-model/delta.md` section 3 (advisory lock, D-14)
  - `R/automation/usecase-desc.md` UC-AUT-10; `R/automation/workflow-desc.md` section 4; `R/requirements.md` section 7.1
  - `node_modules/next/dist/docs/01-app/02-guides/instrumentation.md`, `01-app/03-api-reference/03-file-conventions/instrumentation.md`
  - `src/app/api/health/route.ts`, `src/services/health.ts`
- **Write**
  - `src/services/scheduler.ts`, `src/db/scheduler.ts`, `instrumentation.ts` (location per the Next docs; it ended up as `src/instrumentation.ts`), `src/services/health.ts` (adds tick information)
  - `scripts/scenarios/tick-restart.ts`
- **Definition of done**
  - Of two concurrent `runTick` calls only one gets the advisory lock (asserted in `tick-restart.ts`).
  - `tick-restart.ts`: an enrollment sits in a Wait, process state is discarded (a new scheduler instance), the clock is advanced and the next `runTick` continues; an email left after a crash after transaction A is sent, and only once; the tick order is `sweepMissed` -> `processRetries` -> `processEnrollment` (asserted by the order of log events).
  - Manual: with `npm run dev` running, after `npm run clock -- advance` there is a tick log within 5 seconds; `/api/health` shows the latest tick.

## T19 Owner page automation status and enrollment actions [P1; the "in an automation" badge and held reason are P0, put into T17's minimal page]

- **Depends on**: T18
- **Read**
  - `D/automation/automation-api/delta.md` section 2; `D/automation/automation-crud/delta.md` for `listEnrollmentsForOwner`, `previewEnrollment`, `enrollOwners`, `retryEnrollment`, `skipFailedStep`, `cancelEnrollment`
  - `R/automation/usecase-desc.md` UC-AUT-05, 09, 11
  - `docs/2.design/frontend/pages.md` sections 4, 5
- **Write**
  - The "Add owners" dialog and the enrollment list on the canvas page; the automation status section of the Owner page; wire enrollment into `getOwnerPage`
- **Definition of done**
  - Manual walkthrough of UC-AUT-05, 09, 11: before joining, the Owners who would be held are listed with reasons; the Owner page shows the current step, the held / deferred reason and expected send time, and for failed the reason and the Retry / Skip / End buttons.
  - The Owner list and header show an "in an automation" badge.
  - Not done: the sent-emails list and status filter of UC-AUT-11.

## T20 Full rule regression and offline end-to-end walkthrough [P1]

- **Depends on**: T19
- **Read**
  - `PRODUCT_RULES.md` in full
  - `tests/rules/product-rules.test.ts`
  - `R/import/usecase-desc.md` "acceptance checklist"
- **Write**
  - All remaining `it.todo` in `tests/rules/product-rules.test.ts` become real tests
  - `docs/3.coding/walkthrough.md`: the offline walkthrough record (commands, clock settings, what was seen; not committed)
- **Definition of done**
  - There is no `it.todo` in `product-rules.test.ts`.
  - Offline walkthrough (`RESEND_API_KEY` empty): `seed:demo` -> send from the Owner page -> `simulate-reply --deliveries 2` -> record a commitment -> advance the clock to missed -> start an automation and advance the clock across a Sunday -> stop and restart `npm run dev` and continue. Write the result of each step into walkthrough.md. (The real restart of `npm run dev` was not done; restart recovery is covered by `tick-restart.ts`.)

## T21 README [P0, 1h, starts Saturday 21:00 regardless of progress]

- **Depends on**: T20
- **Read**
  - The brief's README requirements and "Email set-up"
  - The clock section at the end of `PRODUCT_RULES.md`
  - `R/requirements.md` section 11 (TBD-01 to 33)
  - `docs/2.design/design-check.md` in full (decision records D-01 to D-15, known gaps)
  - `docs/3.coding/walkthrough.md`, `docs/3.coding/guardrails-setup.md`
- **Write**
  - A notes section in the root `README.md`, with four subsections:
    1. How to run it: install, `db:migrate`, `seed:demo`, Resend configuration, how to use `npm run clock`;
    2. Key decisions and trade-offs, rule interpretations: every interpretation cites a TBD number and every decision cites a D number;
    3. What I would do with more time: from the known gaps in design-check and the optional items not done;
    4. Where AI tools helped and where a person had to step in.
  - State which optional item was chosen (Unmatched replies) and why.
  - **Design decisions go into the README** (most working notes are not committed): one or two sentences "decision + cost" for each of D-01 to D-15; the reading of rule 4 deceased / sold (design-check section 3 (8)); the P1/P2 items that were cut are listed under "what I would do with more time".
- **Definition of done**
  - All four items are present; every rule interpretation can be understood on its own in the README (no references to docs/ paths); the commands in the text can be run as written.

## ~~T22 Real Resend end-to-end test~~ (merged into T11's definition of done)

## ~~T23 Document the design separately~~ (deleted: design decisions go into the README; `design-check.md` is committed alongside it)
