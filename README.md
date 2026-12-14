# ArrearsDesk

A small collections tool for the staff of a property **managing agent**: the company that runs apartment buildings for their owners and collects each owner's yearly service charge. Some owners pay late or not at all, and staff have to chase them politely, fairly and within a set of rules. In ArrearsDesk, staff:

1. **import** a messy spreadsheet export from the agent's accounts system (column mapping, preview, merge suggestions, re-import that keeps staff edits, skipped rows with reasons);
2. work from each **owner's page**: balance per client, receivables, an email conversation with real replies, a timeline, promises to pay (commitments and instalment plans), disputes and do-not-contact flags;
3. design reminder **automations** on a drag-and-drop canvas (Send email, Wait, Branch), validate them and enrol owners, with a scheduler that respects sending windows, a daily cap and retries.

Stack: Next.js, React, TypeScript, Postgres (plain SQL migrations), [React Flow](https://reactflow.dev), Tailwind + shadcn/ui, and [Resend](https://resend.com) for sending and receiving email. The business rules the app follows are in [`PRODUCT_RULES.md`](PRODUCT_RULES.md); the requirements, design review and task plan are in [`docs/`](docs/README.md).

References like `D-07` below are my design decisions (listed in full in section 2), and `TBD-18` are places where the rules or the data left a question open and I picked an interpretation; the full list is in docs/1.req/requirements.md. Where I did not verify something, I say so.

### Terms

| Term | Meaning |
|---|---|
| **Client** | A managing agent using the app. One agent looks after several Developments. |
| **Development** | A building or estate. |
| **Unit** | One apartment or house in a Development. A Unit can have joint owners. |
| **Owner** | A person who owns one or more Units, possibly across Developments and Clients. |
| **Receivable** | One amount charged to a Unit (service charge, sinking fund, insurance levy, ...). The export calls these demands. A credit note is a negative receivable. |
| **Balance** | What is still unpaid. Anything unpaid after its due date is overdue (in arrears). |
| **Commitment** | An owner's promise to pay: one date, or a plan of instalments. Missing an instalment breaks it. |
| **Disputed** / **Do not contact** | Flags that stop chasing a charge, or stop all email to an owner. |

## 1. How to run it

Prerequisites: Node.js 20+ and Postgres 15+.

```bash
npm install
cp .env.example .env.local        # set DATABASE_URL (and the email variables below if you want real email)
createdb arrears_desk
npm run db:migrate                # applies migrations/*.sql; safe to re-run
npm run seed:demo                 # imports both sample CSVs through the import service (repeatable, a no-op the second time)
npm run dev                       # http://localhost:3000, health at /api/health
```

**What `seed:demo` decides.** Wherever the import preview asks staff to decide, the seed always takes the most conservative option, by the same rule for any data and never by looking at specific rows: a contact conflict gets **Use none** (the owner keeps what is on record; a new owner gets no value), a Unit owner conflict gets **Skip these rows**, and a missing Unit gets **Keep**. It **never merges any owners**: every merge suggestion is left pending for staff, because rule 2 requires staff to confirm a merge (it must never happen silently) and a merge cannot be undone; after seeding, Declan Kennedy is still two Owners with his suggestion waiting on the preview. It also overrides values the preview only pre-selected as suggestions. Why: a seed script cannot tell which of two values is right, and a wrong guess looks like real data afterwards (for example, picking the first email for Úna Daly saved Liam Gallagher's address on her record, so automations would have written to the wrong person). Leaving a gap is visible and safe: she shows up under "no usable email" and staff fix it on the Owner page, and skipped rows can be re-imported once staff decide. The scenario `scripts/scenarios/seed-demo.ts` checks this on the sample files.

`seed:demo` imports both sample files. If you want to test importing and re-importing yourself on `/import`, don't run it first.

Pages: `/import` (upload, map, preview, commit), `/owners` (list, Owner page, `/owners/unmatched`), `/automations` (canvas, enrolment).

**Checks.** `npm run verify` runs typecheck, `check:rules` (an architecture linter, see section 2), unit tests and the end-to-end scenario scripts. The scenarios need a separate, throwaway database because each one truncates every business table. Create it and point `DATABASE_URL_TEST` at it in `.env.local`; you don't need to migrate it, because the scenarios apply any pending migrations themselves (as described above):

```bash
createdb arrears_desk_test       # then set DATABASE_URL_TEST=postgres://.../arrears_desk_test
npm run verify
```

`verify` fails if `DATABASE_URL_TEST` is not set; it never falls back to your dev database. Individual commands: `npm run typecheck`, `npm run check:rules`, `npm test`.

**Offline mode (default).** With `RESEND_API_KEY` empty, emails are written to `.mailbox/outbox/`. To simulate a reply, take the `replyTo` address from a file in `.mailbox/outbox/` (it looks like `reply+<32 hex>@<receiving domain>`; set `EMAIL_RECEIVING_DOMAIN` to any value, e.g. `test.resend.app`, when offline) and run:

```bash
npm run email:simulate-reply -- --to reply+<token>@<domain> --text "I can pay 500 on Friday" --deliveries 2
```

`--deliveries 2` posts the same webhook twice; only one reply appears.

**Real Resend.** Follow [Email set-up](#email-set-up) below (`RESEND_API_KEY`, `EMAIL_FROM`, `EMAIL_REDIRECT_TO`, `EMAIL_RECEIVING_DOMAIN`, `RESEND_WEBHOOK_SECRET`, a tunnel, a webhook for `email.received` pointing at `/api/webhooks/resend`). Nothing in this section changes it. **Verified with real Resend:** I sent an email to an owner from the Owner page and replied from Gmail. The reply appeared in the same conversation within a minute, once only. After I re-sent the webhook from the Resend dashboard, there was still only one reply.

**The clock** (for rules 9, 12 and 15). The app's "now" is stored in the database, so you can move it while the app is running (the running app picks changes up within about a second, no restart). Times without a zone are Irish local time.

```bash
npm run clock -- show
npm run clock -- set 2026-03-02T09:00            # Irish local time; keeps the current speed
npm run clock -- set 2026-03-02T09:00 --freeze   # ...and stops the clock there
npm run clock -- set 2026-03-02T09:00Z           # an exact UTC instant
npm run clock -- advance 1d                      # also 3h, 30m, 90s, -1d
npm run clock -- speed 288                       # a day lasts 5 minutes (0 = frozen, 1 = real time)
npm run clock -- reset                           # back to real time
```

Virtual time = anchor + elapsed real time x speed. Wait steps, the 08:00-20:00 window, the one-email-a-day count, instalment dates and the 3-day "missed" rule all use this clock. With `npm run dev` running, the scheduler ticks every few seconds, so after `advance` an automation moves on by itself. Suggested walk-through: `clock set 2026-11-23T10:00 --freeze`, message an owner from the Owner page, run `simulate-reply`, record a commitment, `clock advance` past the third day after an instalment, turn on an automation and advance across a Sunday. I ran this offline through the services with a script, and later by hand in the browser with a frozen clock, including a real restart of `npm run dev` (see Verification below).

**Verification.** I walked the main flow of all three parts in a browser with Playwright, including dragging steps onto the canvas, connecting them, and the 10-second Owner page auto-refresh (text already typed in a form is not lost). By hand in the browser, with a frozen clock, I also tested attaching an Unmatched reply, the sending window and the daily cap, a reply stopping an automation, and a broken instalment commitment. The real Resend round trip is described in section 1. **Real restart:** I stopped `npm run dev` during a Wait, advanced the clock past the Wait and started it again. The enrollment carried on and the first email was not sent twice; the second email was deferred to 08:00 the next day by the daily cap and went out normally after I advanced the clock.

## 2. Key decisions, trade-offs and rule interpretations

### Architecture

Layers are enforced by `npm run check:rules` (a custom AST check, with positive and negative tests): `src/domain` is pure (no `pg`, `next`, email, `fs` or clock; `now` is a parameter), `src/db` holds all SQL (parameterised only), `src/services` orchestrates and is the only place that reads the clock or sends mail, and `src/app` only calls services. Money is integer cents; Irish time helpers are in `src/lib/irish-time.ts`. Mail can only leave through `services/messaging.ts`, which checks eligibility first, so the "never email a Do-not-contact owner" rule cannot be bypassed by a UI path. `src/lib/email.ts` is untouched.

### Design decisions

| ID | Decision and cost |
|---|---|
| D-01 | An automation enrolment is bound to **one Client**, chosen when staff start it; balance, chaseable receivables and Branch questions are all computed for that Client (TBD-04). Cost: an owner who owes two Clients needs two enrolments, which share the daily cap so one is deferred. |
| D-02 | The Client is read **per row from the file's Client column** (required mapping), matched exactly on a normalised name; unseen Clients are listed in the preview as "will create" (TBD-08). Cost: a renamed Client looks like a new one, and that preview line is the only warning. |
| D-03 | Calendar dates (due dates, instalment dates, the daily-quota date) are Postgres `date`, not `timestamptz`, because a due date is a day, not an instant, and a midnight timestamp shifts by a day across Irish summer time. Cost: differs from "timestamps everywhere", and code has separate date and instant types. |
| D-04 | Every incoming email is first stored in an append-only `inbound_email` table keyed by Resend's email id; a reply in a conversation is a message row pointing at it, and an Unmatched reply is simply one with no message pointing at it. Duplicate webhooks then collapse on one primary key (rule 7). Cost: reading a conversation joins two tables. |
| D-05 | Constraints first (unique and partial unique indexes, composite foreign keys, checks). Triggers are used only to make three tables append-only. Business judgement (eligibility, terminal states) lives once in `src/domain`, with status updates written as `where status = <old>` so a lost race changes zero rows. Cost: those rules have no database backstop, only domain tests and the `check:rules` linter. |
| D-06 | Enumerations are `text` plus `check`, not Postgres enums, since enum values are hard to remove and migrations are append-only. Cost: value lists exist in both SQL and TypeScript. |
| D-07 | Business timestamps have **no `default now()`**; the service reads the app clock once and passes it in, so the virtual clock never disagrees with the database. Cost: every insert must supply a time (forgetting is a `not null` error, which is intended). The 24-hour Resend idempotency window is the one place that looks at real time. |
| D-08 | Merging owners: a merge confirmed in the import preview simply creates one owner. Two **existing** owners can only be merged if the one being absorbed has no messages, commitments, enrolments or quota rows. Cost: owners who already have history cannot be merged in the app; the preview shows "cannot merge yet" with the reason. The timeline is not rewritten and is read along the merge chain. |
| D-09 | A draft automation canvas is stored as React Flow JSON; turning it on validates it and writes a normalised `graph` onto the same row, and enrolments refer to steps by text id. Live automations are read-only (copy to a draft to edit; TBD-26). Cost: "current step exists and is a Send step" is guaranteed by domain tests (`canvas.test.ts`), not by foreign keys. |
| D-10 | Merge suggestions are keyed by an anchor `<client>\|<unit ref>\|<name key>` and a pair is unique in either order, so a decision made in one import still applies to the next. Cost: a renamed owner or changed Unit Ref produces a new suggestion. |
| D-11 | The "one automated email per owner per day" cap is its own table, `automation_daily_quota (owner_id, irish_date)` as primary key, written in the same transaction as the message; a failed or cancelled send deletes the row. Automatic retries only happen while still inside Mon-Sat 08:00-20:00 on the same Irish date; otherwise the step fails visibly, the quota is released and staff retry. Cost: "every sending or sent automated email has a quota row" is kept by service transactions and scenario tests, not by a constraint. |
| D-12 | **Paid comes from the file only** (TBD-18). Marking an instalment paid does not change the receivable. To avoid chasing someone who has just finished paying, receivables covered by a completed commitment whose outstanding has not dropped since are excluded from the chaseable balance and flagged "waiting for the accounts file to confirm payment". Cost: the balance on the Owner page does not reflect staff-marked payments until the next import. |
| D-13 | Scenario scripts run against a separate `DATABASE_URL_TEST`, truncating all business tables first. Cost: they must run one at a time, and `verify` fails if the variable is unset. |
| D-14 | The scheduler takes a Postgres advisory lock per tick and skips the tick if it cannot get it; there is no lease table. Row locks and the quota primary key are the real safety net. The last tick time is kept in memory for `/api/health`. A manual retry more than 24 hours after the first attempt just resends with the same idempotency key and says so on the timeline (TBD-32, simplified). Cost: you cannot see which process holds the lock; fine on one machine. |
| D-15 | Rule 2 ("don't merge on email alone") is enforced in `domain/merge.ts` and its tests, not by a check constraint. An email can only be supporting evidence. The preview groups suggestions per name key. Cost: no database guarantee, but adding fuzzy name matching later needs no migration. |

### Rule interpretations

- **Rule 1, no guessing dates or amounts.** Rows with unparseable, ambiguous or empty dates/amounts are skipped with a reason and appear in the downloadable skipped-rows CSV. The date format (DD/MM or MM/DD) is chosen by staff in the mapping step and the batch cannot be previewed without it.
- **Rule 2, merging.** Two people with the same normalised name on different Units produce a *suggestion*; staff confirm. A shared email, phone or address is only shown next to the suggestion as supporting evidence and never creates one. Undecided suggestions count as "do not merge" and come back next import (TBD-12, TBD-07: no un-merge in this version). A Unit whose rows disagree on Owner 1 (the RI-N06 case) is a "Unit owner conflict" staff must resolve and is never unioned silently (TBD-09). Conflicting contact details are listed and staff choose; the only pre-selection is the value already on record, and not even that if another owner in the file also gives it (a likely typing slip). Empty or invalid values are ignored in the comparison (TBD-10). The file's single set of contact details belongs to Owner 1 (Owner 2 has none; staff can add them, TBD-13).
- **Rule 3, re-import.** A field staff changed is kept unless the file's value differs from the file's value last time. A Demand Ref that now appears under another Unit is skipped (TBD-14). Receivables missing from a new file are listed, not deleted (TBD-11). Archived Units that reappear are un-archived and listed (TBD-06). Archived Unit receivables are not chased but still shown and labelled (TBD-15). Missing Units are only compared within Clients that appear anywhere in the file, including skipped rows (D-02).
- **Rule 4, notes.** Do-not-contact, disputed, deceased and sold notes become flags and survive skipped rows (notes on skipped rows still apply; ones that cannot be attributed to an owner are listed in the preview). If a note disappears from a later file, the flag is not cleared automatically: better to over-block than to email wrongly (TBD-01). If staff cleared a flag, it is not re-applied unless the note text itself changed (TBD-01). A new owner appearing for a Unit ends the old ownership and clears "sold" (TBD-02). **Deceased and sold, my reading:** deceased pauses *automated* email and the page shows a prominent warning on manual sending, which is still allowed; sold (Unit-level) removes that Unit's receivables from the chaseable balance and does not affect the owner's other Units. Only Do-not-contact blocks every email (rule 5).
- **Rules 5 and 6, recipients.** Staff-sent mail to a Unit goes to each co-owner with a usable email, each in their own conversation (TBD-03); if any selected recipient is blocked the whole send is refused, with the reason. Reply addresses carry a per-message token so a reply is attributed to the right owner even though every reply comes from the same inbox.
- **Rule 7, replies.** Replies are matched by the token in the reply address, then by `In-Reply-To`. Duplicate deliveries are harmless (D-04). A reply to a merged-away owner goes to the surviving owner. "Last message" in the owners list means the owner's last *incoming* mail (TBD-22). With real Resend a reply showed up in the right conversation within a minute (checked by hand, not by an automated test).
- **Rule 8, who is chased.** A receivable is due from its due date inclusive, so it can be chased on the day it is due (TBD-27). Branch questions: "replied" means the owner wrote after this enrolment started (including a reply staff attached from Unmatched); "has a commitment" means an active one for this Client; "balance over 1,000" is strictly greater than 1,000.00 for this Client (TBD-28). A held-back owner stays held with the reason shown, rather than being dropped (TBD-05).
- **Rule 9, time window and cap.** The window is `08:00 <= t < 20:00` Irish time, Monday to Saturday, so 19:59 sends and 20:00 does not (TBD-33). The cap counts automated emails that are sending or sent, per Irish date and per owner across all automations and Clients; failed or cancelled ones do not count (TBD-29). Wait steps use virtual time and are not extended by pauses (TBD-24). Cycles are not allowed in the canvas, because they would re-reach a Send step (TBD-25). A Send step copies its template text at design time (TBD-30), and the commitment-schedule template is not allowed in automations. The same owner cannot be in the same automation twice for the same Client at once (TBD-31).
- **Rule 10, reply stops automation.** Any reply, including one staff attach from Unmatched, stops the owner's automated emails until staff resume (TBD-21).
- **Rules 11 to 16, commitments.** A plan has at least two instalments (single payment is exactly one) and at most 12. A broken commitment stays broken even if the missed instalment is paid later; staff record a new one (TBD-19). Missed means the fourth day after the due date at 00:00 Irish time, so due 2026-03-02 is missed from 2026-03-06 00:00 (TBD-20). If a later import changes what is outstanding, the commitment is neither changed nor voided; the page warns and staff decide (TBD-17). If the confirmation email fails, the commitment is still saved and the failure is logged and shown rather than rolled back.

### Extra feature: Unmatched replies

I picked the Unmatched inbox because the rules say a reply that cannot be matched "must not be lost" (rule 7), and because the whole reply path depends on a trick (the per-message reply address) that can fail in real life: someone replies from another account, the token is stripped, or a webhook arrives for an unknown id. An inbox with an "attach to owner" action is the safety net for that, it is small because D-04 already stores every inbound email, and it also gave me a natural test of rule 10 (attaching counts as a reply and stops automation). I skipped a dashboard, settings, online payment and sign-in on purpose: the core flows and the rules matter more.

## 3. What I would do with more time

Not done, in rough priority order:

- **Merging owners who already have history** (D-08), and an un-merge (TBD-07).
- **Unfinished pieces of the automations UI.** The enrolment screen has no list of sent emails per enrolment and no status filter. The End button (cancel an enrollment) I used by hand; Retry and Skip exist but were not clicked by me.
- **Paid on staff-marked instalments** (D-12): record payments as a ledger entry that survives re-import, with conflict handling.
- **Fuzzy name matching** for merge suggestions (D-10, D-15), and showing "same demand twice in one period" evidence more prominently.
- **Quoted text in replies.** A reply is shown in full, including the quoted original that the mail client adds. I would store the full text but show only the new part, with the quote collapsed, using a language-independent rule (Gmail writes the 'On … wrote:' line in the user's own language).
- **Logging and monitoring.** `log.ts` does not mask email addresses and has no tests; the scheduler's health is only the last tick time on `/api/health`.
- **Check gaps in my own linter.** It scans `src/` and `tests/` but not `scripts/`; it cannot see SQL built into a variable first, or `Number.parseInt("12.50")`.
- **Not built at all:** dashboard, settings (per-Client contact hours and sender name, template editing), Clients and Developments pages, Stripe pay-online, sign-in and "who did what" on the timeline.

## 4. Where AI tools helped and where I stepped in

I used Claude Code throughout: first to read the requirements and rules and turn them into a design (data model, API, workflows, a numbered decision log and a coverage table for the 16 rules), then to split the work into small tasks, each done in its own session and each finished only when `npm run verify` was green.

**How I worked**
- I followed Lauren Tan's "All Code Is Slop (Except Mine)": build the constraints first (layer checks, a controllable clock, `verify`), then the features, and where possible, turn a mistake the AI made into a machine check (for example, `check:rules` now forbids a second `<main>` in a page).
- Spec -> design -> tickets -> implement, with the documents in `docs/`.
- Design choices I rejected: the clock was a synchronous `now()` with a manual `syncClock`, which could read stale time, so I made `now()` async. The design had 8 triggers; I cut them to 1, because they duplicated domain logic in SQL and cannot see the virtual clock.
- I used a fresh session only to review the design, and cut a batch of tables and mechanisms on its advice (D-08, D-09, D-11 to D-15).
- Problems I found while testing: importing the original file and then the update file, back and forth, created duplicate owners (fixed, with a scenario test). `seed:demo` picked the first candidate value by default and saved Liam Gallagher's email on Úna Daly. I did not hard-code the right answer. Instead the seed follows a general rule of never deciding for staff, and the product no longer pre-selects an email that another owner in the file also gives.

**Where it helped most**
- Turning the rules and the messy CSVs into an inventory of edge cases up front (the listed TBD interpretations come from that).
- The bulk implementation: migrations and constraint tests, the pure domain modules with unit tests, services, the pages, the canvas, and 20-odd scenario scripts against a real database.
- Building the guardrails first (the `check:rules` linter, `verify`, a controllable clock) so later sessions could not quietly break layering, add a raw `new Date()`, or send email outside the messaging service. Several rule checks were deliberately tested by writing a violating file and seeing it fail.
- Review passes: the design was reviewed before coding and I changed it based on that (for example D-08, D-09, D-11 to D-15 are simplifications that came from that review, mostly cutting tables and triggers that duplicated domain logic).

**Where I had to step in**
- Choosing interpretations the rules leave open (Client binding, window end, who counts as "replied", deceased and sold) and deciding what to cut to fit the time.
- Scope control: the model preferred more machinery (merge-with-rewrite, materialised steps, lease tables); I cut those and recorded the cost.
- Tool limits: the AI sessions could not use the real Resend account, so I did the real round trip myself, and I did the hand-tested browser checks listed under Verification in section 1 myself. Where a session reported something as done, the notes distinguish "tested by a scenario" from "only fetched the page".
- Gaps found late: one session produced a single scenario file where the checklist asked for several, and I had it filled in separately.
- Tooling versions: ESLint plugins did not support the installed TypeScript, which is why the checker is a small custom script, and I pinned Vitest 4 for the Node version in use.

More on how the work was planned: [docs/README.md](docs/README.md).

---

## Email set-up

You can build everything offline first. With `RESEND_API_KEY` empty, `sendEmail()` writes emails to `.mailbox/outbox/` and `npm run email:simulate-reply` writes replies to `.mailbox/inbox/` before posting the webhook.

To send and receive real email:

1. Create a free account at [resend.com](https://resend.com). The free plan covers sending and receiving.
2. Create an API key. Put it in `.env.local` as `RESEND_API_KEY`.
3. Set `EMAIL_REDIRECT_TO` to the email address you signed up with. Without your own domain, Resend only lets `onboarding@resend.dev` send to that address, which is why every email is redirected there.
4. In the Resend dashboard, find your **receiving address** (Emails → Receiving). It looks like `anything@<id>.resend.app`: any address at that domain reaches you. Put the domain in `EMAIL_RECEIVING_DOMAIN`.
5. Give your local app a public URL so Resend can reach it. For example [ngrok](https://ngrok.com/download): sign up free, install it, and copy your free domain from the dashboard (Domains). It stays the same every time, so you only set up the webhook once:
   ```bash
   ngrok http --url=<your-domain>.ngrok-free.app 3000
   ```
   No account? `cloudflared tunnel --url http://localhost:3000` ([install](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)) works too, but its URL changes every run, so you'd update the webhook each time. Deploying the app also works.
6. In Resend, add a webhook to `https://<your-url>/api/webhooks/resend` for the `email.received` event. Put its signing secret in `RESEND_WEBHOOK_SECRET`.

Resend's docs: [receiving emails](https://resend.com/docs/dashboard/receiving/introduction), [getting a received email's content](https://resend.com/docs/dashboard/receiving/get-email-content), and [verifying webhooks](https://resend.com/docs/dashboard/webhooks/verify-webhooks-requests).

Never commit your API key or webhook secret. `.env.local` is already in `.gitignore`.

## Project layout

| Path | What it is |
|---|---|
| `data/*.csv` | Two sample exports (an initial one and a later update), with deliberately bad, duplicated and ambiguous rows. All people and contacts in them are fictional. |
| `PRODUCT_RULES.md` | The business rules. |
| `templates/*.md` | Email templates with `{{placeholders}}`. |
| `migrations/` | The Postgres schema, as append-only SQL files. |
| `src/domain/` | Pure business logic (no I/O; `now` is passed in). |
| `src/db/` | All SQL and transactions. |
| `src/services/` | Orchestration: read, decide, write, send. The only place that reads the clock or sends email. |
| `src/app/` | Pages, server actions and route handlers (including the inbound email webhook). |
| `src/lib/email.ts` | The email boundary: `sendEmail()` and `getReceivedEmail()`, offline or through Resend. |
| `scripts/` | Migrations, the app clock, the demo seed, the reply simulator, the rule checker and end-to-end scenarios. |
| `tests/` | Unit tests (Vitest). |
