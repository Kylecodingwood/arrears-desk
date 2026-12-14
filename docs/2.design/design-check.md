# 2.design design review

> Status: **design reviewed and implemented; revised on 2026-11-27 after the pre-implementation review** (D-08, D-09, D-11 revised; D-12 to D-15 added; see section 2). Where this file and the code differ, the code is right.
> The decision records in section 2 follow "background - decision - cost" and were moved into the root README. Section 4 traces each business rule to the constraint, function and test that guard it.

---

## 1. TBDs decided in this phase

### TBD-04: when an Owner owes money under several Clients, which Client does an automated email chase -- decided

**Decision**: an enrollment is bound to **one Client**, chosen when it is started (`automation_enrollment.client_id`). This round chases only that Client's debt; the balance, the chaseable Receivables, and the Branch questions "has a commitment?" and "balance over EUR 1,000?" are all computed for that Client. The cap of at most one email per day is still counted per **Owner**, across all automations and all Clients (the primary key of `automation_daily_quota` is `(owner_id, irish_date)`, with no client).

**Knock-on revision to TBD-31**: "only one open enrollment per Owner in the same automation" is now counted per **(automation, owner, client)**, so the same Owner can have one enrollment in the same automation for each of two Clients. Constraint: `automation_enrollment_one_open_uq`.

**Reason**: one email can only involve one Client's money ("money owed to one Client can never pay another's"); choosing at start time means staff know whose money this round is chasing, and the email content, balance and commitment checks are unambiguous.
**Cost**: an Owner who owes two Clients needs staff to start two enrollments; the two share the daily quota, so one of them is deferred (`defer_code = 'daily_cap'`) and the page shows the reason.

### TBD-08: read the Client from a column in the file, or choose it at upload -- decided

**Decision**: read the Client **row by row from the file's Client column**.

- The Client column is a **required** column mapping; without it the batch cannot reach the preview.
- Existing Clients are matched **exactly** on the normalised name (trimmed, whitespace collapsed, lower-cased; `client_name_key_uq`); there is no fuzzy matching.
- A Client appearing in the file for the first time is listed separately in the preview as "will create Client", and is created when staff confirm the import.
- **Comparison scope for missing Units** (UC-IMP-11): only Units under Clients that appear in **any row** of this file are compared, **including skipped rows**. A Unit that appears in any row (including a skipped row) is not missing. For this reason `import_row` fills `client_key` and `unit_ref_key` for skipped rows too, where it can.

**Reason**: both sample files write the Client in the same column, and one file can in theory contain several Clients; choosing at upload could contradict the file's content. Skipped rows count as "appeared" so that one row with a wrong date does not list a whole Unit as missing and get it archived by mistake.
**Cost**: a change in how a Client name is written (for example a rename) is treated as a new Client; the "will create Client" section of the preview is the only hint staff get of this.

## 2. Decision records

| ID | Topic |
|---|---|
| D-01 | TBD-04: an enrollment is bound to one Client (see section 1) |
| D-02 | TBD-08: the Client is read per row from the file (see section 1) |
| D-03 | Calendar dates use `date`, not timestamptz |
| D-04 | The `inbound_email` table replaces `UnmatchedReply` |
| D-05 | Constraints first; triggers only for append-only tables |
| D-06 | Enumerations are text + check |
| D-07 | Business time is passed in by the app, never a database default |
| D-08 | When merging Owners, rewrite foreign keys; the timeline is not rewritten and is read along the merge chain |
| D-09 | The draft canvas is stored as jsonb; turning it on writes a normalised graph |
| D-10 | Merge suggestions use a Unit-anchored name key, not owner_id |
| D-11 | The daily quota is its own table with a one-way reference to message; automated retries never leave the sending window or quota date |
| D-12 | Paid comes from the file only; Receivables covered by a completed commitment are temporarily not chaseable (TBD-18 revised) |
| D-13 | Scenario tests use a separate test database + TRUNCATE |
| D-14 | Scheduler mutual exclusion uses an advisory lock, no lease table |
| D-15 | Rule 2 is guaranteed by domain, not by a check that locks down the suggestion source |

### D-03 Calendar dates use `date`

- **Background**: the requirement says "use timestamptz for time throughout". But due dates, instalment dates and the daily-quota date are Irish calendar days, not instants. Rule 1 forbids guessing dates; storing a calendar day as timestamptz means choosing a midnight in some time zone, and reading it back converts it to UTC or the server time zone and is off by a day (during Irish summer time, 00:00 is 23:00 UTC the previous day).
- **Decision**: `receivable.due_date`, `instalment.due_date` and `automation_daily_quota.irish_date` use `date`. The service computes the Irish date with `irishDate(now)` and passes it in. All **instants** are still timestamptz.
- **Cost**: differs from the letter of the requirement and needs confirming in review; the code must distinguish "date" from "instant" (separate TypeScript types in `src/lib/irish-time.ts`).

### D-04 `inbound_email` replaces `UnmatchedReply`

- **Background**: the 1.req entities say "matched replies go in Message, unmatched ones in UnmatchedReply". Rule 7's "a webhook delivered twice is recorded once" would then have to be de-duplicated across two tables, which a constraint cannot do.
- **Decision**: every incoming email is first stored in `inbound_email` (append-only), keyed by Resend's `email_id`; `match_result` records the automatic matching result at receipt. A reply in a conversation is a `message` row that references `inbound_email`, with `unique (inbound_email_id)`; an inbound_email with no message pointing at it is Unmatched, and when staff attach it, a message row is inserted.
- **Cost**: the reply body and the conversation sit in two tables, so reading a conversation needs a join; the requirements entity name differs from the table, which `requirements.md` section 9 explains.

### D-05 Constraints first; triggers only for append-only tables

- **Background**: the user asked that "any rule that can be guaranteed by a database constraint should be", so concurrency and code bugs cannot slip past. The first design also used 7 triggers as a backstop for business judgement (terminal states cannot be left, key columns cannot change, send eligibility, canvas freeze, insert guards). Review found these triggers re-implemented domain's judgement in SQL, giving two copies of the logic, and that triggers cannot see the app clock.
- **Decision**: unique indexes, partial unique indexes, foreign keys (including composite foreign keys and state cascades) and check constraints are all kept. The only trigger kept is `forbid_update_delete()`, for the append-only tables: `timeline_event`, `inbound_email`, `send_attempt`. Business judgement is implemented once, in `src/domain`; every status update carries the old state (`where status = '<old state>'`; 0 rows affected means a concurrent conflict and the transaction rolls back). The rules the triggers used to guard are listed one by one, with the function and test, in section 4.
- **Cost**: rules such as "terminal states cannot be left" and "a DNC Owner gets no email" lose a database backstop and rest entirely on domain functions plus tests; someone who bypasses `src/db` and writes SQL directly can break them. Two checks compensate: `scripts/scenarios/constraints.ts` (tests only the 14 constraints that carry business rules and asserts the constraint name, see tasks T01) and the check-rules `default now()` rule; the existing check-rules rule "email only through services/messaging.ts" keeps the send entry point unique, so the eligibility check cannot be bypassed.

### D-06 Enumerations are text + check

- **Background**: adding a value to a pg enum needs `alter type`, removing one is almost impossible, and migrations can only add files.
- **Decision**: `text` + `check (col in (...))`.
- **Cost**: the list of enum values lives in both SQL and TypeScript; the constraint tests are what reveal a mismatch.

### D-07 Business time is passed in by the app

- **Background**: the app's "now" is virtual time (`npm run clock`) while the database's `now()` is real time. If a column default were `now()`, then with the clock set to 2026-03-06 a newly written row would carry the real date, and the timeline and the rule 15 checks would be wrong.
- **Decision**: business-time columns have no default; the service calls `await now()` once and passes it in as a parameter. Only the `_real_at` diagnostic columns use `default now()`. The 24-hour window in TBD-32 is the exception and looks at real time, because Resend de-duplicates on real time.
- **Cost**: every insert must pass the time; forgetting it raises a `not null` error (which is a good thing). The check-rules rule that confines `default now()` in migrations to `_real_at` columns (rule i) now exists.

### D-08 Merging Owners (revised 2026-11-27: only Owners with no history can be merged)

- **Background**: the original design rewrote `owner_id` in a dozen tables at merge time, with all foreign keys deferrable. Review found that the absorbed Owner's `stopped_by_reply_message_id` composite foreign key necessarily fails once message is rewritten, that `field_override` conflicts were not listed, and that implementation and testing would cost about 3 to 4 hours. In practice merges almost always happen at the import preview stage.
- **Decision**: a merge confirmed in the preview simply creates a single Owner at commit time; two Owners that already exist can be merged only if the absorbed one has no messages, commitments, enrollments or quota rows, and only `unit_ownership` and `field_override` are rewritten, with the flags taking the union. Foreign keys are no longer deferrable. The timeline is not rewritten and is read along the merge chain.
- **Cost**: two Owners that already have history cannot be merged in ArrearsDesk; the preview shows "cannot merge yet" with the reason. Listed in the README under "What I would do with more time".

### D-09 The draft canvas is stored as jsonb; once live, it runs directly from the normalised graph (revised 2026-11-27)

- **Background**: the original design materialised the canvas into two append-only tables, `automation_step` and `automation_edge`, when turned on, with typed composite foreign key constraints. Once live the canvas is read-only anyway, so materialising only stored a second copy.
- **Decision**: `automation.canvas` holds the React Flow jsonb; when turned on and `validate` passes, a normalised `graph` (jsonb) is generated and written to the same row, and `automation_graph_ck` guarantees that live/stopped rows have a graph. Enrollment and message refer to steps by text `step_id`. All shape rules are guaranteed by `domain/canvas.ts` + `canvas.test.ts`.
- **Cost**: "the current step exists and is a Send step" loses its database backstop and relies on domain tests; in return two tables, two triggers and three composite foreign keys and their tests are gone (about 2 to 3 hours).

### D-10 Merge suggestions use a Unit-anchored name key

- **Background**: suggestions are produced at preview time, and the new side may not have an Owner row yet; TBD-12 requires decisions to apply across batches.
- **Decision**: anchor = `<client>|<unit_ref>|<name_key>`; the unordered pair `(anchor_a < anchor_b)` is unique; a check guarantees both ends have the same name key (rule 2 enforced by the database: a suggestion cannot arise from an email). This check was later removed, see D-15.
- **Cost**: an Owner renaming themselves (a changed name key) produces a new suggestion; the same goes for a changed Unit Ref.

### D-11 The daily quota is its own table, with a one-way reference to message

- **Background**: rule 9 requires "at most one email per person per day" across all automations, all Clients and all Units, with no gap under concurrency. A partial unique index on message would need an "Irish date" column, and failed and cancelled emails must release the quota. The first design used two initially-deferred foreign keys so the quota table and message referenced each other, giving a one-to-one correspondence; review found this too convoluted.
- **Decision**: `automation_daily_quota (owner_id, irish_date)` is the primary key, `message_id unique`, with the foreign key `(message_id, owner_id, message_source) → message(id, owner_id, source)`, one-way. The send function inserts the message and then the quota row in the same transaction, and a primary-key conflict rolls the whole transaction back; when a send fails or is cancelled, the same transaction deletes the quota row.
- **Cost**: "every sending or sent automated email has a quota row" is no longer guaranteed by the database; it is guaranteed by the transactions in `sendAutomationStep`, `markFailed` and `cancelMessage` and by the scenario test `automation-quota.ts` (which asserts the two counts are equal).
- **Revision (review point 3)**: an automated email is automatically retried only while "still inside the Mon-Sat 08:00-20:00 window and the Irish date equals the quota row's date"; otherwise it is set to failed, the quota is released, the enrollment becomes failed, and staff retry. Otherwise the 60-minute backoff could fire after 20:00, on a Sunday or the next day, when there is no quota row yet (violating rule 9).

### D-12 Paid comes from the file only (TBD-18 revised)

- **Background**: the original design allocated the amount to the Receivable's Paid when an instalment was marked paid, which needed an `instalment_allocation` table, undo, a `paid_cents` field_override and conflict handling for "changed during the file period". Rule 15 only requires that staff can mark an instalment paid.
- **Decision**: the allocation table and staff edits of `paid_cents` were deleted; Paid comes only from the import file. A Receivable that is covered by a completed commitment and whose outstanding has not dropped below the recorded value does not count in the chaseable balance (`chaseableReceivables`), until the file updates its Paid.
- **Cost**: the balance on the Owner page does not reflect staff-marked payments until the next import; the page labels these Receivables "waiting for the accounts file to confirm payment". Saved about 3 hours.

### D-13 Scenario tests use a separate test database + TRUNCATE

- **Decision**: scenario scripts connect to `DATABASE_URL_TEST` (migrated with `DATABASE_URL=$DATABASE_URL_TEST npm run db:migrate`), and before each scenario run `TRUNCATE ... RESTART IDENTITY CASCADE` on all business tables. `forbid_update_delete` is a row-level `before update or delete` trigger that `TRUNCATE` does not fire, so `migrate.mjs` needs no change and no separate schema is needed.
- **Cost**: scenarios must run serially (they share one test database); if `DATABASE_URL_TEST` is unset, verify fails outright and does not fall back to the development database.

### D-14 Scheduler mutual exclusion uses an advisory lock

- **Background**: the original design kept a `scheduler_lease` table so only one scheduler loop ran at a time, and `retryFailed` returned `confirm_required` when staff retried more than 24 hours after the first attempt (outside Resend's idempotency window), asking for confirmation. Both were more machinery than a single-machine demo needs.
- **Decision**: at the start of a tick, `pg_try_advisory_lock`; if it cannot be taken, skip this round; there is no lease table. The time of the latest tick is kept in process memory for `/api/health`. The enrollment row lock and the quota primary key remain the real safety net. The confirmation step was removed: a staff retry always resends at once with the same idempotency key, and when more than 24 hours of real time have passed since the first attempt, the timeline notes it.
- **Cost**: you cannot see which process holds the lock; irrelevant for a single-machine demo.

### D-15 Rule 2 is guaranteed by domain

- **Decision**: `merge_suggestion_name_ck` was deleted. The rule for producing suggestions lives only in `domain/merge.ts`; an email can only be supporting evidence and cannot produce a suggestion on its own, guaranteed by `merge.test.ts`. The preview groups the suggestions for one person by `name_key`.
- **Reason**: a check that locks "suggestions come only from the name key" into the database would need a new migration whenever approximate name matching is added; and when one person has n Units, pairwise suggestions would number n squared.

## 3. Known gaps and open points

(1) ~~DNC / deceased notes on skipped rows~~ **Decided**: they still apply to the Owner; when the Owner cannot be identified they are listed in the preview as "notes that cannot be attributed" for staff (`notesFromSkippedRows` in `domain/reconcile.ts`).

(2) **The requirements word the Unit address and the Owner address inconsistently**: in the schema the address sits on `owner` (Owner 1's postal address), and the file's single set of contact details belongs to Owner 1.

(3) **Handling merge conflicts**: see D-08; this version only blocks and explains, with no automatic resolution.

(4) **The frontend design was written as one page-level document**, with no per-page documents or checklists.

(5) ~~Service, api, workflow and page designs not yet written~~ **Done**, and implemented.

(6) ~~This phase only writes documents; the coding tasks are:~~ **Done**: `scripts/scenarios/constraints.ts`, check-rules rule i, the tests and scenarios listed in section 4, `src/lib/log.ts`, `src/instrumentation.ts`, `scripts/seed-demo.ts`. One gap remains: `log.ts` does not mask email addresses and has no tests (see README section 3).

(7) **Knock-on change from D-04**: with `inbound_email` append-only, "attached" is no longer a status column but "a message (`source = 'unmatched_attach'`) references it"; the Unmatched list = the `inbound_email` rows that no message references.

(8) **How rule 4's "deceased" and "sold" affect manual sending (an interpretation, written into the README)**: deceased -> automated email is paused, manual sending is allowed but the page shows a prominent warning; sold (Unit level) -> that Unit's Receivables are excluded from the chaseable balance and the Owner's other Units are unaffected; neither blocks manual sending other than confirmation emails. Only DNC blocks every email (rule 5).

## 4. Rule traceability

For each rule in `PRODUCT_RULES.md`: the database constraint that guards it (if any), the domain function or service that decides it, and the test that proves it. Constraint names are asserted by `scripts/scenarios/constraints.ts` (only the 14 that carry a business rule); everything else is asserted by the tests named here. `tests/rules/product-rules.test.ts` has one entry per rule on the pure domain functions, and `npm run verify` runs all of it.

| Rule | Constraint | Function | Test |
|---|---|---|---|
| 1 Never guess numbers and dates | `import_batch_mapping_ck`, `import_row_skip_ck` | `parseAmount`, `parseDate`, `inferDateFormat` in `domain/parse.ts`; `saveMapping`, `previewBatch` in `services/import.ts` | `tests/domain/parse.test.ts`; `scripts/scenarios/import-preview.ts` |
| 2 Never merge on email alone | `merge_suggestion_anchors_uq` (a pair is asked about once); the no-email-only-suggestions guarantee is in the domain (D-15) | `suggestMerges`, `mergeBlockers` in `domain/merge.ts`; `matchOwner` in `domain/reconcile.ts` | `tests/domain/merge.test.ts` (Úna Daly and Liam Gallagher); `scripts/scenarios/import-decisions.ts`, `owner-merge.ts` |
| 3 Re-import creates no duplicates | `receivable_client_demand_ref_uq`, `unit_client_unit_ref_uq`, `unit_ownership_one_current_uq` | `reconcile`, `matchOwner`, `flagChanges` in `domain/reconcile.ts`; `commitBatch` in `services/import.ts` | `tests/domain/reconcile.test.ts`; `scripts/scenarios/import-twice.ts`, `import-update.ts` |
| 4 DNC, dispute, deceased and sold notes are kept and change behaviour | `owner_dnc_source_ck`, `receivable_disputed_ck` | `parseNote` in `domain/notes.ts`; `notesFromSkippedRows`, `flagChanges` in `domain/reconcile.ts` | `tests/domain/notes.test.ts`, `reconcile.test.ts`; `scripts/scenarios/owner-flags.ts` |
| 5 DNC: no email of any kind | none (D-05) | `canEmail` in `domain/eligibility.ts`, called by every send entry point in `services/messaging.ts`; check-rules keeps `sendEmail()` behind that service | `tests/domain/eligibility.test.ts`; `scripts/scenarios/manual-send.ts`, `send-retry.ts`; `tests/rules/check-rules.test.ts` |
| 6 One email per joint owner; replies belong to who replied | `message_inbound_email_uq` | `recipientsForUnit` in `domain/recipients.ts`; `matchInbound` in `domain/inbound.ts` | `tests/domain/recipients.test.ts`, `inbound.test.ts`; `scripts/scenarios/manual-send.ts` |
| 7 Replies land in the right conversation; unmatched ones are not lost | `inbound_email_pkey` (a redelivery is one row), `message_inbound_email_uq`; append-only trigger on `inbound_email` | `recordInbound`, `attachUnmatched` in `services/messaging.ts`; `matchInbound` | `tests/domain/inbound.test.ts`; `scripts/scenarios/inbound-webhook.ts`, `unmatched-attach.ts` |
| 8 Automations do not chase DNC, balances <= 0, disputed or not-yet-due | none | `chaseableReceivables`, `chaseableBalance` in `domain/balance.ts`; `holdReason` in `domain/enrollment.ts` | `tests/domain/balance.test.ts`, `enrollment.test.ts`; `scripts/scenarios/automation-hold.ts` |
| 9 Mon-Sat 08:00-20:00 Irish time; one automated email per person per day | `automation_daily_quota_pkey`, `automation_daily_quota_message_fk`, `message_one_per_step_uq` | `inSendWindow`, `nextWindowStart` in `domain/schedule.ts`; `nextRetry` in `domain/retry.ts`; `sendAutomationStep` in `services/messaging.ts` | `tests/domain/schedule.test.ts`, `retry.test.ts`; `scripts/scenarios/automation-window.ts`, `automation-quota.ts` |
| 10 A reply stops automation; staff resume | none | `recordInbound`, `attachUnmatched` set the stop; `reevaluateOwner` in `services/automation.ts` holds running enrollments | `scripts/scenarios/inbound-webhook.ts`, `automation-hold.ts` |
| 11 Commitment shape, scope and total | `instalment_seq_ck`, `commitment_receivable_receivable_fk`, `commitment_receivable_outstanding_ck` | `validatePlan` in `domain/commitment.ts` | `tests/domain/commitment.test.ts` |
| 12 Instalment dates in the future, increasing, first within 30 days | `instalment_date_uq` (no repeated date) | `validatePlan` | `tests/domain/commitment.test.ts` |
| 13 One active commitment per Client | `commitment_one_active_per_client_uq`, `commitment_receivable_one_active_uq` | `recordCommitment` in `services/commitment.ts` | `scripts/scenarios/commitment.ts`, `constraints.ts` |
| 14 Receivables under an active commitment are not chased | none | `chaseableReceivables` (also excludes completed commitments the file has not yet confirmed, D-12) | `tests/domain/balance.test.ts` |
| 15 Staff mark paid; 3 days unpaid is missed, the commitment broken | `instalment_status_ck` | `missedInstalments`, `nextStatus` in `domain/commitment.ts`; `markInstalmentPaid`, `sweepMissed` in `services/commitment.ts` | `tests/domain/commitment.test.ts`; `scripts/scenarios/commitment-missed.ts` |
| 16 Confirmation email after recording a commitment (except DNC) | `message_one_confirmation_uq` | `sendCommitmentConfirmation` in `services/messaging.ts` | `scripts/scenarios/commitment.ts` |
