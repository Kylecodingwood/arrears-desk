# ArrearsDesk Requirements Specification

| Item | Content |
|---|---|
| Version | 1.0 |
| Date | 2026-11-28 |
| Status | Implemented; reconciled with the code and `design-check.md` |
| Sources | the original product brief (not included in this repository), [`PRODUCT_RULES.md`](../../PRODUCT_RULES.md) (rules 1-16), the two CSVs under `data/` |
| Authority | Business rules follow `PRODUCT_RULES.md`; when this document conflicts with it, this document is changed |

In this document "rule N" means rule N of `PRODUCT_RULES.md`, and "Part N" means the matching part of the original brief (Part 1 Import, Part 2 Owners, Part 3 Automations). Items marked **Interpretation** are judgements we made where the rules are silent; they are summarised in the root README. Items marked **TBD** are open or decided questions, collected in section 11.

---

## 1. Purpose

State what ArrearsDesk will and will not do in this phase, and which use case carries each business rule. This is the basis for `2.design` and for later implementation and testing.

## 2. Project overview

### 2.1 Background

Apartment owners pay a yearly service charge and other fees. The managing agent (called a **Client** in this system) collects the money, and staff need to chase owners who are behind, politely, fairly and within the rules. The Client exports a CSV from its accounting system listing all owners and receivables.

### 2.2 Goals

Staff can:
1. Import the accounting CSV without guessing, losing or duplicating anything, even when the data is dirty;
2. On the Owner page, see how much the Owner owes, email them, read their replies and record their payment commitment;
3. Design automations on a canvas that send chasing emails according to the rules.

**Success criterion**: the app is tested against the 16 rules in `PRODUCT_RULES.md` with dirty data, duplicate webhook deliveries, an unreliable email service and real replies. Obeying every rule matters more than a polished UI.

### 2.3 Scope

**Must do in this phase**: Part 1 (Import), Part 2 (Owners), Part 3 (Automations); plus the minimal Unmatched replies feature that rule 7 requires (see UC-OWN-08).

**Not in this phase**:
- Login and permissions (one staff role only; the timeline does not record "who did it")
- Dashboard, Settings (sending window, sender name per Client), Clients and Developments pages, online payment
- Multi-tenant isolation, performance and availability targets (see section 8)

Optional extensions are considered only after Parts 1-3 work end to end; whichever are done are listed in the README.

### 2.4 Roles

| Role | Description |
|---|---|
| Staff | The only user role. Imports, views and edits Owners, sends email, records commitments, designs and starts automations |
| Owner | Does not log in; only receives and replies to email |
| System (scheduler) | Advances automations, decides whether an instalment is missed, handles webhooks |
| Tester | Uses the app clock to test the time-based rules (rules 9, 12, 15) |

### 2.5 System positioning

A single-machine Next.js app, data in Postgres, email sent and received through Resend. All outgoing email is redirected by `src/lib/email.ts` to the developer's own mailbox (see section 7.2).

## 3. Glossary

| Term | Meaning |
|---|---|
| Client | A managing agent company, for example Harbour Property Management. Manages one or more Developments |
| Development | A building or estate, for example Harbour View |
| Block | A subdivision of a Development, for example A or North. The export has a column for it |
| Unit | One apartment or house, identified by its Unit Ref, for example HA-A03 |
| Owner | One person. May own several Units, even across Clients, but always has exactly one Owner and one Owner page |
| Joint owners | Co-owners. Each is fully liable for the whole Unit's receivables |
| UnitOwnership | The relationship between an Owner and a Unit, with a start and an end; when the owner changes, the old relationship is marked as ended |
| Receivable | One amount due, called a demand in the export and identified by Demand Ref. Types include Service charge, Sinking fund, Insurance levy, Credit note, etc. |
| Credit note | A refund; a Receivable with a negative amount |
| Outstanding | Unpaid amount of one Receivable = amount - paid; may be negative |
| Balance | Unit balance = sum of the outstanding of its Receivables; Owner balance is totalled per Client and is never netted across Clients |
| Overdue / arrears | Still not fully paid after the due date |
| Disputed | A Receivable the Owner questions. It is not chased until the dispute is resolved |
| Do not contact (DNC) | No email of any kind may be sent to this Owner |
| Commitment | An Owner's promise to pay: in full once, or a payment plan of 2 to 12 instalments |
| Instalment | One part of a commitment |
| Missed / Broken | An instalment still unpaid 3 days after its due date is missed, and its commitment becomes broken |
| Automation | A chasing flow designed by staff on the canvas, made of Start, Send email, Wait, Branch and End |
| Enrollment | One Owner's run through one automation; each advances independently |
| Held back | The automation wanted to send but a rule held it; the reason is shown on the Owner page |
| Unmatched reply | A reply that cannot be tied to an Owner |
| App clock | The app's "now", which can be frozen, sped up or shifted to test time rules |
| Irish time | The Europe/Dublin time zone, including daylight saving |

## 4. Business overview

### 4.1 Main flow

Import the CSV -> Owners, Units and Receivables are stored -> staff view and communicate on the Owner page -> staff record a commitment or mark a dispute or DNC -> staff enrol Owners in an automation -> the system sends email according to the rules -> the automation stops when the Owner replies -> staff handle the reply.

### 4.2 Observations on the data

`data/owners-and-receivables.csv` has 47 data rows, and `data/owners-and-receivables-update.csv` is the export one week later, with 45 rows. Each row is one Receivable, carrying the Unit and Owner it belongs to. The problems observed and how this phase handles them are below; the detailed rules are in UC-IMP-02, 03 and 06.

| Type | Example | Handling |
|---|---|---|
| Ambiguous dates | `01/10/2026`, `10/01/2026` and similar, where DD/MM and MM/DD are both plausible; the majority of dates | When mapping columns, staff choose one date format for the whole file and the system pre-fills it from evidence (the file contains `31/10/2026`, and 31 cannot be a month, so DD/MM is pre-filled); import proceeds only after staff confirm |
| Unambiguous dates | `1 Oct 2026`, `2026-10-01` | Normalised directly |
| Non-existent dates | `31/09/2026` | Skipped, with the reason stated |
| Ambiguous or invalid amounts | `1.340,00`, `one thousand`, empty amount | Skipped, with the reason stated (unlike dates, an amount format cannot be decided once for the whole file) |
| Amounts with a currency symbol | `€1,495.00` | **Interpretation**: the format is unambiguous; strip the symbol and thousands separator and normalise, listed as "cleaned" |
| Fully duplicated rows | D-1042 appears twice with identical content | **Interpretation**: merged into one Receivable, marked "deduplicated" in the preview, not counted as skipped |
| Same Demand Ref with conflicting content | In the original file D-1049 has two rows with different amounts (1875.50 and 1395.00) | The whole group is skipped with the reason stated; in the update file D-1049 has one correct row and imports normally |
| Inconsistent names or formats | `Harbourview` and `Harbour View`; `  FERGAL QUINN  `; emails with surrounding spaces or different case | **Interpretation**: under the same Client, names equal after ignoring case and spaces are one Development; names are trimmed; emails are trimmed and lower-cased. All are listed as "cleaned" |
| Invalid contact details | `padraig.murphy6@@example.com`; phone `0871234` with the wrong number of digits | **Interpretation**: the Owner is imported as usual; an invalid email counts as "no usable email", an invalid phone is only flagged; the original values are kept |
| No email | Gráinne Nolan | Flagged as "no usable email" |
| Shared email | One of Úna Daly's rows uses Liam Gallagher's email | Must not cause a merge (rule 2) |
| Possibly the same person | Aoife Byrne has two Units; Declan Kennedy owns MI-106 and is a joint owner of RI-S04 | Shown to staff as a merge suggestion, merged only after confirmation (UC-IMP-04) |
| Missing Unit Ref | Clodagh Brennan's D-1133 | **Interpretation**: skipped, with the reason stated |
| Overseas postal address | Clodagh Brennan's London address | Imported as usual, stored as is |
| Owners differ across rows of one Unit | HA-A04 has Owner 2 (Emer O'Brien) on only some rows; RI-S04 has Declan Kennedy on only some rows; **RI-N06's Owner 1 is Saoirse Sheridan on some rows and Aoife Byrne on others** | Where Owner 2 is merely missing on some rows: take the union. Where Owner 1 differs: see TBD-09 |
| Contact details differ across rows of one Owner | Úna Daly (RI-N05) has her own email on one row and Liam Gallagher's on another; Clodagh Brennan's phone and address differ between two rows; one of Sorcha Mac Giolla's phones is invalid; one of Gráinne Nolan's rows lacks a phone | Empty and invalid values are left out of the comparison; conflicts that remain: see TBD-10 |
| No contact columns for Owner 2 | The file has only one set of email, phone and address | **Interpretation**: that set belongs to Owner 1; Owner 2 has no contact details and is flagged "no usable email"; staff can add them on the Owner page (see TBD-13) |
| Overpayment | D-1112 due 1875.00, paid 2000.00 | Outstanding is -125; imported as usual |
| Notes | DNC, Disputed, deceased, sold, Investor, Refund, Arrears carried forward | See UC-IMP-06 |

Changes in the update file relative to the original (used to accept UC-IMP-08 to 11): some data is corrected; MI-101 is fully paid and MI-103 is partly paid; RI-N04 has a new owner, Ruth Delaney, and an extra Receivable D-1322; MI-106 is gone; Deirdre Dunne has a new email.

## 5. Use case overview

Priority: **P0** means the brief asks for it explicitly or a rule directly constrains it; **P1** means the brief mentions it but the implementation can be simplified.

### 5.1 import (Part 1, rules 1-4)

| ID | Name | Priority | Key points | Rules |
|---|---|---|---|---|
| UC-IMP-01 | Upload CSV | P0 | Staff upload the export file; the Client is read row by row from the file's Client column (TBD-08 decided, see design-check.md) | — |
| UC-IMP-02 | Map columns and confirm the file's date format | P0 | The system pre-fills obvious mappings from the column names and staff can change them; in the same step staff choose the date format for the whole file, which the system pre-fills from evidence and shows the evidence (for example "found 31/10/2026; 31 cannot be a month"). Staff cannot proceed until confirmed | 1 |
| UC-IMP-03 | Preview the import result | P0 | Before anything is saved, show what will be created, what will be updated, what was cleaned, and which rows are skipped and why | 1, 3 |
| UC-IMP-04 | Confirm merging of possibly-the-same people | P0 | See "Deciding who is the same person" below | 2 |
| UC-IMP-05 | Flag Owners with no usable email | P0 | An Owner with no email or an invalid email carries a flag, visible in the preview and on the Owner page; automations cannot email them | 6, Part 1 |
| UC-IMP-06 | Parse notes into flags and keep the original text | P0 | See "Handling notes" below | 4, 5, 8 |
| UC-IMP-07 | Confirm the import | P0 | After staff confirm, everything is written in one transaction; an ImportBatch and one ImportRow record per row are created; the timeline records one "imported / updated" entry | 3 |
| UC-IMP-08 | Re-import: update without duplicating | P0 | Importing the same file twice creates no duplicate Owner, Unit or Receivable; a corrected file only updates. **Paid is updated**: for example MI-101 fully paid and MI-103 partly paid change the balance accordingly | 3 |
| UC-IMP-09 | Keep fields staff have edited | P0 | A field staff changed in ArrearsDesk (for example a corrected email) is kept on re-import **unless the file itself changed that field**. Rule: if this file's value differs from the value the file gave at the last import, the file "changed it"; the file then wins, and the timeline records "staff edit overridden by file". Flags produced by notes (DNC, disputed, etc.) follow the same rule, see TBD-01 | 3, 4, Part 1 |
| UC-IMP-10 | Change of owner | P0 | The file shows a Unit's owner changed (RI-N04: Cathal Lynch -> Ruth Delaney): create Ruth's UnitOwnership; Cathal's relationship is marked "ended", stays on his timeline and is not deleted; the Unit's Receivables (D-1168, D-1322) follow the Unit and become the new owner's responsibility | 3 |
| UC-IMP-11 | Handle Units missing from the new file | P0 | List Units present last time but absent now (for example MI-106); staff choose one by one whether to archive; nothing is archived automatically | Part 1 |
| UC-IMP-12 | Download skipped rows | P0 | Skipped rows can be downloaded as a CSV with the original columns plus a column giving the reason | Part 1 |

**Deciding who is the same person (UC-IMP-04)**
- If the normalised names are equal, the pair is shown to staff as a possible same person, together with whether phone, postal address and email match, as supporting evidence.
- A matching email alone is never grounds (rule 2).
- Until staff confirm, they are treated as different people. Even when everything matches (for example the two Aoife Byrne rows) it must go through "suggest -> confirm".
- Declan Kennedy is Owner 2 on RI-S04, and the email and phone on that row belong to Owner 1; he has no contact details of his own. So the decision cannot require matching contact details; it looks only at the name, and the other evidence is for reference.
- **Requirement constraint**: a re-import must recognise existing Owners. Recognition cannot rely on email (Deirdre Dunne changed email in the update file), and a merge staff confirmed must be remembered next time, never split again or suggested again. In the implementation an existing Owner is recognised by Client + Unit + normalised name (never by email), and a merge decision is remembered through the merge suggestion (D-10 in `design-check.md`).

**Handling notes (UC-IMP-06)**

Whatever the note, the original text is stored in full and shown on the Owner page (rule 4).

| Note | Example | Flag produced and effect |
|---|---|---|
| DNC | Eoin Fitzgerald (HA-A02): solicitor acting | The Owner is set to do not contact (rules 5, 8) |
| Disputed | D-1091: water ingress in bathroom | This Receivable is marked disputed and the automation does not chase it (rule 8) |
| Deceased | Róisín Ní Bhriain (MI-102) | The Owner's automations are paused and a badge is added; manual email is still allowed, but the page warns "contact the executor of the estate" |
| Sold | RI-N04: Owner sold unit 03/2026 | Sold applies to the Unit, not the person: this Unit's Receivables are excluded from automations and a badge is added. Cathal Lynch's other Units can still be chased as usual |
| Other | Investor, Refund of 2025 overcharge, Arrears carried forward, New owner registered | Kept and shown as is; behaviour does not change |

Notes are recognised by keyword matching. The result is shown in the preview, so staff can see what each note was recognised as.

**Flags on re-import (see TBD-01)**: flags produced by notes and staff's manual edits coexist under the same rule as UC-IMP-09. If a note disappears from the file, the flag is not cleared automatically; a flag staff cleared by hand is not set again as long as the note's original text in the file has not changed. Only when the note's original text itself changes is it judged again.

### 5.2 owner (Part 2, rules 5-7, 11-16)

| ID | Name | Priority | Key points | Rules |
|---|---|---|---|---|
| UC-OWN-01 | Owner list | P0 | One row per Owner: name, balance, status (disputed, DNC, commitment active, etc.), Development and Unit, email, phone, time of the last message. Searchable; **sortable by balance or last-message time**; **filterable by status or missing contact details**; click through to the Owner page | — |
| UC-OWN-02 | Owner page header and badges | P0 | Name, contact details, and the badges staff must know first: **disputed, do not contact, in an automation, commitment broken**; also deceased, sold unit, no usable email, automation paused | 4, 15 |
| UC-OWN-03 | Balance overview and Receivable detail | P0 | Balance shown per Client; Receivables listed by Development and Unit: type, period, due date, amount, paid, outstanding, **how overdue** (calculated on app-clock time). A balance can be negative | Balance definition |
| UC-OWN-04 | Edit Owner contact details | P0 | Staff can change email, phone and address; a change is recorded as a FieldOverride, which is the prerequisite for UC-IMP-09; the timeline records the change | Part 1 |
| UC-OWN-05 | Send email | P0 | Written by hand in the conversation, or started from a template and then edited; all placeholders must be filled (section 7.2); cannot be sent to a DNC Owner (button disabled with the reason shown); cannot be sent to an Owner with no usable email. **Joint owners**: see the interpretation below | 5, 6 |
| UC-OWN-06 | Show failed sends and retry | P0 | A message that failed to send shows its failed status and reason in the conversation, and staff can retry; a retry never causes the Owner to receive two emails | — |
| UC-OWN-07 | Receive replies | P0 | An Owner's reply appears in their conversation within 1 minute of arriving, directly under the email it replies to; the same webhook delivered more than once is recorded once; a reply belongs to the person who actually replied (each joint owner's replies are their own) | 6, 7 |
| UC-OWN-08 | Handle unmatched replies | P0 | A reply that cannot be matched must not be lost; it goes into the Unmatched replies list, where staff can view it and attach it to an Owner; once attached it appears in that Owner's conversation and timeline | 7 |
| UC-OWN-09 | View the timeline | P0 | All events in reverse chronological order: imports or updates, messages, replies, commitments, automation steps, status changes | — |
| UC-OWN-10 | Mark and clear a dispute | P0 | Staff can mark a Receivable as disputed or clear it; recorded on the timeline | 8 |
| UC-OWN-11 | Set and clear do not contact | P0 | Once set, no email can be sent (manual, automated or commitment-confirmation); recorded on the timeline | 5 |
| UC-OWN-12 | Pause and resume automations | P0 | Staff can pause or resume this Owner's automations; a stop caused by the Owner's reply (rule 10) is also resumed here | 10 |
| UC-OWN-13 | Record a commitment | P0 | In full once (one instalment), or a plan of 2 to 12 instalments; covers specified Receivables, all of the same Client, with a total not above the sum of their outstanding; instalment dates are in the future and increasing, with the first within 30 days from today; at most one active commitment per Owner per Client; a DNC Owner can still have one recorded. After recording, a commitment-confirmation email is sent immediately: like a manual send it is not bound by the rule 9 window or daily cap and does not use the daily quota; but it is not sent to a DNC Owner (rule 5) | 11, 12, 13, 16, 5 |
| UC-OWN-14 | Mark an instalment paid | P0 | Staff mark one instalment as paid (a missed one too); only the instalment changes, the Receivable's Paid does not (it comes only from import files, D-12); once all are paid the commitment becomes completed. A mistaken mark can be undone | 15 |
| UC-OWN-15 | System decides missed and broken | P0 | An instalment still unpaid 3 days after its due date is marked missed and the commitment becomes broken; the Owner page shows the commitment broken badge; the Receivables it covered can be chased by automations again. Decided on app-clock time | 15, 14 |

**Emailing joint owners (interpretation, for your review)**: rule 6 says "a message sent to joint owners goes to each of them who has a usable email".
- Automations and commitment-confirmations are sent about a Unit's debt, so every joint owner of the Unit with a usable email gets one email each, in their own conversation. Automated emails each use their own owner's daily quota; commitment-confirmation does not use quota (see UC-OWN-13). Automations enrol per Owner, and when started, joint owners of the same Unit are by default enrolled together (TBD-23).
- When staff send a manual email from one Owner's page, by default it goes only to that Owner, with a note that they have joint owners who can be ticked to receive it too; each person gets a separate email, recipients are never combined.

### 5.3 automation (Part 3, rules 8-10, 14)

| ID | Name | Priority | Key points | Rules |
|---|---|---|---|---|
| UC-AUT-01 | Arrange steps on the canvas | P0 | Drag Send email, Wait (minutes) and Branch (yes/no question) from the step library onto the canvas, place them between Start and End and connect them. Branch questions include at least "Has replied?", "Has a commitment?", "Balance over €1,000?" | — |
| UC-AUT-02 | Edit the template and preview with real data | P0 | A Send email step picks a template; staff can edit the subject and body and pick a real Owner to preview the rendering; the preview shows which placeholders have no value | section 7.2 |
| UC-AUT-03 | Validation before going live | P0 | Checks: everything connected, no dead ends, both exits of every Branch used; on failure, say which node and how to fix it; cannot go live without passing | — |
| UC-AUT-04 | Save and load | P0 | Save the canvas (nodes, edges, positions, step configuration) and restore it unchanged when reopened | — |
| UC-AUT-05 | Start for selected Owners | P0 | Staff select Owners and start; each Owner gets one enrollment | — |
| UC-AUT-06 | Advance independently | P0 | Each enrollment advances on its own; a Branch decides on the Owner's data **at that moment**, not at start time | — |
| UC-AUT-07 | Sending eligibility and time window | P0 | Checks before sending: not DNC; the chaseable balance is above zero; only Receivables that are due, not disputed, not covered by an active commitment and not on a sold Unit are chased; the Owner is not paused or stopped by a reply; the time is Monday to Saturday 08:00-20:00 Irish time; **at most one automated email per Owner per day across all automations**. When held, the reason is recorded and shown on the Owner page | 8, 9, 10, 14 |
| UC-AUT-08 | Stop after a reply | P0 | After an Owner replies, automated sends to them stop in all automations until staff resume | 10 |
| UC-AUT-09 | Retry on failure without sending twice | P0 | When `sendEmail()` fails, retry sensibly according to whether it is retryable; the same step for the same Owner is never sent twice; a final failure must be visible on the Owner page and in the automation | — |
| UC-AUT-10 | Continue after a restart | P0 | If `npm run dev` is stopped during a Wait and started again, Owners continue from where they were | — |
| UC-AUT-11 | Owner page shows automation status | P0 | The Owner page shows which step of which automation they are at, what has been sent, and why they were held | 8, 9 |

**What happens after a hold (interpretation, for your review)**
- The sending window is Irish time from 08:00 until before 20:00, that is 08:00 <= current time < 20:00; 19:59 can send, **exactly 20:00 cannot** (TBD-33).
- Outside the window, or when one has already been sent that day: the enrollment waits at this step and tries again at the next permitted moment; the step is not skipped.
- DNC, chaseable balance not above zero, paused, stopped by a reply: the enrollment is in the held state and shows the reason; once the condition clears (for example staff resume) it continues from this step.
- Automated emails are separated by Client: one email concerns the Receivables of one Client only, and the balance is calculated for that Client. When an Owner owes under several Clients, the Client chosen at start is used (TBD-04 decided, see design-check.md).
- The automation design follows the TBD-04 decision (see design-check.md) and the interpretations TBD-23 to TBD-33.

## 6. Business rules to use cases

| Rule | Summary | Use cases |
|---|---|---|
| 1 | Never guess numbers and dates | UC-IMP-02, 03 |
| 2 | Never merge because emails match; possible same persons are confirmed by staff | UC-IMP-04 |
| 3 | Re-import creates no duplicates; a corrected file only updates | UC-IMP-07, 08, 09, 10; TBD-01 (a flag staff cleared is not set again on re-import) |
| 4 | DNC, dispute, deceased and sold notes must not be lost, and change behaviour | UC-IMP-06, UC-OWN-02; TBD-01 (a note disappearing does not clear the flag automatically) |
| 5 | DNC: no email of any kind; a commitment can still be recorded | UC-OWN-05, 11, 13 |
| 6 | One email per joint owner; replies belong to whoever replied | UC-OWN-05, 07 |
| 7 | A reply appears in the right conversation within 1 minute; unmatched ones must not be lost | UC-OWN-07, 08 |
| 8 | Automations do not email DNC Owners or balances <= 0; they do not chase disputed or not-yet-due Receivables | UC-AUT-07 |
| 9 | Monday to Saturday 08:00-20:00 Irish time; at most one automated email per person per day | UC-AUT-07 |
| 10 | Stop after a reply; staff resume | UC-AUT-08, UC-OWN-12 |
| 11 | Shape, scope and total cap of a commitment | UC-OWN-13 |
| 12 | Instalment dates in the future, increasing, first within 30 days | UC-OWN-13 |
| 13 | At most one active commitment per Client | UC-OWN-13 |
| 14 | Receivables covered by an active commitment are not chased by automations | UC-AUT-07 |
| 15 | Staff mark paid; unpaid after 3 days is missed, commitment broken | UC-OWN-14, 15, 02 |
| 16 | Send a commitment-confirmation after recording a commitment (except DNC) | UC-OWN-13 |

## 7. Cross-cutting requirements

### 7.1 Clock

- Rules 9, 12 and 15 depend on time, and nobody testing them will really wait days. Every "now" in the app comes from the controllable app clock, which supports: freezing "now"; speeding up so a day lasts a few minutes (for example a second email can go out after a 5-minute Wait); shifting forward; and returning to real time.
- Changing the time needs no restart; the running app picks it up within about 1 second.
- The sending window, the division into "days", days overdue, the 30-day limit and the 3-day grace period are all calculated in Irish time (Europe/Dublin, including daylight saving).
- Implemented: `npm run clock -- show | set | advance | speed | reset`, the root README (section 1) explains how to use it.

### 7.2 Email

- **One exit only**: all outgoing email goes through `sendEmail()`, and inside the app it may only be called through `services/messaging.ts`, which checks sending eligibility first.
- **Redirect**: all email goes to the developer's own mailbox, so every reply is "from the developer". The sender address cannot tell which Owner a reply belongs to, so every outgoing message carries a per-message token in its `replyTo` address (`reply+<token>@<receiving domain>`); an incoming reply is matched by that token first, then by `In-Reply-To`, and a sender address shared by several Owners is never guessed (it goes to Unmatched).
- **Reply latency**: a reply appears in the right Owner's conversation within 1 minute of arriving (rule 7).
- **Webhook**: processed only after signature verification (svix); the same email's webhook delivered more than once is recorded once (rule 7).
- **Placeholders**: `sendEmail()` rejects a subject or body that still contains `{{...}}`. When rendering, every placeholder must have a value; if one is missing nothing is sent and staff are told what is missing (in an automation the step is treated as failed, with the reason shown). The placeholders in the existing templates are: `owner_first_name`, `client_name`, `development_name`, `unit_refs`, `balance`, `oldest_due_date`, `commitment_schedule`.
- **Unreliable service**: in local mode about one in ten sends fails (`EmailProviderError`, with `retryable`), and Resend can fail too. Retries use an idempotency key so the same step for the same Owner never produces two emails.

### 7.3 Consistency and reliability

- An import is committed in one transaction; on failure the whole batch is rolled back.
- Automation progress is stored in the database and continues after a restart.
- Each send attempt (SendAttempt) is recorded, so the result of every attempt can be seen.

### 7.4 Security

- `.env.local` and any secret stay out of the repository and out of the logs.
- Webhooks must be signature-verified.
- All SQL is parameterised.
- There is no login in this phase (see section 2.3).

## 8. Non-functional requirements

| Item | This phase |
|---|---|
| Performance | N/A: a few dozen rows, one staff user |
| Availability | N/A: runs locally on one machine; only required that automations continue after a restart |
| Multi-tenancy | N/A: single tenant, but the data model separates balances by Client |
| Compliance and data retention | N/A: all data is fictional |
| Testability | Required: business rules have automated tests; `npm run verify` runs typecheck, rule checks, tests and scenarios in one command |

## 9. Entity overview

The entities below are conceptual; the tables in `migrations/` are the authority on attributes, keys and relationships. Implementation names differ in a few places (for example UnmatchedReply is realised by the `inbound_email` table, see D-04 in design-check.md).

| Entity | Meaning |
|---|---|
| Client | Managing agent company |
| Development | A building or estate, belongs to one Client |
| Unit | A unit, belongs to one Development; can be archived |
| Owner | An Owner; carries states such as DNC, deceased, no usable email, automation paused |
| UnitOwnership | The relationship between Owner and Unit, with start and end (ended relationships are kept) |
| Receivable | One amount due, identified by Demand Ref; carries disputed, paid, etc. |
| ImportBatch | One import: file, Client, column mapping, date format, status, statistics |
| ImportRow | One row of one import: original content, outcome (created, updated, cleaned, skipped), skip reason |
| MergeSuggestion | A possible-same-person suggestion and staff's decision (merge or not), remembered by the next import |
| FieldOverride | Staff's change to a field, and the value the file gave at the time, used to decide UC-IMP-09 |
| Message | One message in a conversation, outgoing or incoming; carries send status and the message it replies to |
| UnmatchedReply | A reply that cannot be matched, and the result of staff attaching it. Implemented as `inbound_email` rows that no message references (D-04) |
| Commitment | A payment promise: Client, covered Receivables, status (active, completed, broken, etc.) |
| Instalment | One part of a commitment: date, amount, paid, missed |
| TimelineEvent | One event on an Owner's timeline |
| Automation | An automation definition: canvas content, status (draft, live, stopped) |
| AutomationEnrollment | One Owner's run in one automation: current step, status, next run time, hold reason |
| SendAttempt | One send attempt: the message or step it belongs to, idempotency key, result, error |
| AppClock | The app clock settings (implemented, see `migrations/001_app_clock.sql`) |

## 10. Deliverables

- **The README must contain**:
  - How to run it, including email configuration and how to use the clock controls;
  - Key decisions and trade-offs, and the rules where an interpretation was made (every item in this document marked "Interpretation");
  - What would be done with more time;
  - Where AI tools helped and where human intervention was needed;
  - Which optional extensions were done and why (if any);
  - Handling of a change of owner: "When the owner changes, the Unit's unpaid Receivables follow the Unit to the new owner, matching the export file; if the business wants to chase the old owner, staff must handle that manually."
- **Before finishing, test with real Resend**: send email to an Owner, reply from your own mail client, and confirm the reply appears on the right Owner's page, once only, in the right conversation.
- Never commit secrets.

## 11. TBDs and interpretations awaiting review

| ID | Question | Current handling |
|---|---|---|
| TBD-01 | How flags produced by notes coexist with staff's manual edits on re-import | **Interpretation**, in two directions:<br>① A note disappears from the file (for example a DNC note is gone): the flag is not cleared automatically, only a hint is shown in the preview and staff clear it by hand. Better to hold too much than to send by mistake.<br>② Staff cleared a flag by hand in ArrearsDesk (for example cleared D-1091's disputed, cleared DNC), and the next file's matching note has **the same original text**: handled under UC-IMP-09, staff's change is kept and the flag is not set again. Only when the note's original text itself changes is it judged again from the new text and listed in the preview.<br>"The note changed" uses the same rule: this file's note text differs from the text the file gave at the last import. Related rules 3, 4 |
| TBD-02 | When is the Sold flag cleared? In the update file RI-N04's note becomes "New owner registered 11/2026" | **Interpretation**: once the file shows a new owner, the old UnitOwnership ends and the sold flag is cleared with it, recorded on the timeline; the new owner's Receivables can be chased normally |
| TBD-03 | Whether a manual email to joint owners goes to all of them by default | See the interpretation in section 5.2 |
| TBD-04 | When an Owner owes under several Clients, which Client one automated email uses | **Decided, see [design-check.md](../2.design/design-check.md)**: one Client is chosen when the automation is started, and that round chases only that Client's debt; the balance and chaseable Receivables are both calculated for that Client; the once-a-day cap is still counted per Owner across all automations and Clients |
| TBD-05 | When an automation is held by DNC and similar conditions, does it stay held or end the enrollment after a while | See the interpretation in section 5.3: stay held and show the reason |
| TBD-06 | What if an archived Unit appears in the file again | **Interpretation**: it is unarchived automatically and listed in the preview |
| TBD-07 | After merging two Owners, can a wrong merge be split | **Interpretation**: splitting is not supported in this phase; the confirmation before merging must show enough supporting evidence. Two already-existing Owners can be merged only if the absorbed one has no messages, commitments, enrollments or quota rows (D-08 in design-check.md) |
| TBD-08 | Detect the Client from the Client column, or have staff choose it when uploading | **Decided, see [design-check.md](../2.design/design-check.md)**: read row by row from the file's Client column. "Units missing from the new file" are compared only within the Clients that appear on any row of this file (skipped rows included) |
| TBD-09 | Owner 1 differs between rows of one Unit (RI-N06: D-1301 and D-1308 are Saoirse Sheridan, D-1315 is Aoife Byrne) | **Interpretation**: do not guess. A union would make the two joint owners of each other, each fully liable for the whole Unit, with consequences too large. The preview lists it as a "Unit owner conflict" and staff choose "import as joint owners" or "skip the minority side's rows"; the import cannot be confirmed until a choice is made.<br>The preview also shows supporting evidence: "several demands of the same type for the same Unit and period". RI-N06 has two Service charges for 2026 (D-1301 €2100.75, D-1315 €1620.00), and Aoife's own RI-S05 also has a €1620.00 Service charge for 2026 (D-1007), so D-1315 very likely has the wrong Unit |
| TBD-10 | An Owner's valid contact details differ between rows (Úna Daly's email, Clodagh Brennan's phone and address) | **Interpretation**: empty and invalid values are left out of the comparison (so Sorcha and Gráinne have no conflict). Remaining conflicts are listed in the preview with nothing pre-selected; staff choose one, or for email choose "use none" (flagged as no usable email); the import cannot be confirmed until a choice is made |
| TBD-11 | The Unit remains, but one of its Receivables is missing from the new file | **Interpretation**: not deleted and not changed; listed in the preview as "Receivable missing from the file" for staff to know |
| TBD-12 | Staff do not decide on a merge suggestion yet | **Interpretation**: not deciding is allowed; it counts as not merged, the suggestion stays "pending" and is shown again at the next import. This phase offers no merge entry on the Owner page |
| TBD-13 | Where Owner 2's contact details come from | See the interpretation in section 4.2: the file does not provide them, staff add them by hand; once added they are stored as a FieldOverride and the file never overrides them (the file has no such value) |
| TBD-14 | A Demand Ref appears under a different Unit in the new file | **Interpretation**: skip the row, with the reason "Demand Ref already belongs to another Unit" |
| TBD-15 | What to do with the Receivables of an archived Unit | **Interpretation**: not chased and not counted in the chaseable balance; but still shown on the Owner page, labelled "archived", with the amount listed separately; they cannot disappear from the page. Data and timeline are kept |
| TBD-16 | When the Owner list is sorted by balance, which number is used for an Owner across Clients | **Interpretation**: the sum of the parts of each Client's balance that are above zero, with no netting across Clients; the page still shows balances separately per Client |
| TBD-17 | After a commitment is recorded, a re-import changes the covered Receivable's outstanding (for example paid goes up) | **Interpretation**: the commitment is neither adjusted nor voided automatically; the Owner page warns "commitment total now exceeds current outstanding" and staff decide whether to cancel and re-record |
| TBD-18 | Whether marking an instalment paid changes the Receivable's paid amount | **Interpretation (revised 2026-11-27, D-12)**: it does not. Paid comes only from the accounting system's import file; ArrearsDesk does not keep accounts.<br>To avoid an Owner who has paid being chased again: a Receivable covered by a **completed** commitment whose outstanding has not fallen since the commitment was recorded (the file has not yet reflected the payment) is excluded from the chaseable balance (`chaseableReceivables`); once an import file updates its Paid, normal judgement resumes. The Owner page labels such Receivables "waiting for the accounting file to confirm payment".<br>~~Original interpretation: marking paid allocates the amount to the Receivable's Paid and records it as a FieldOverride~~ (removed: it needed an allocation table, undo logic and conflict handling with the file, and rule 15 does not require it) |
| TBD-19 | Whether a commitment recovers when a missed instalment is paid later | **Interpretation**: it can be marked paid afterwards, but the commitment stays broken; staff record a new one if needed |
| TBD-20 | The exact moment of "3 days after the due date" | **Interpretation**: the grace period is three whole days after the due date, and from 00:00 (Irish time) on day 4 the instalment is missed. Example: due 2026-03-02, missed from 2026-03-06 00:00 |
| TBD-21 | Whether attaching an Unmatched reply to an Owner counts as the Owner having replied (rule 10) | **Interpretation**: yes; once attached, automated email to that Owner stops |
| TBD-22 | What "last message" means in the Owner list | **Interpretation**: the time of the Owner's most recent incoming mail, not counting email staff sent |
| TBD-23 | How joint owners are handled in automations | **Interpretation**: enrollments are per Owner. At start, if a ticked Owner has joint owners under that Client, the system points this out and ticks them too by default, and staff can untick. Each advances on their own, uses their own quota and stops on their own reply (rules 6, 10) |
| TBD-24 | How Wait is timed | **Interpretation**: on app-clock time; on reaching the Wait, "end time = now + minutes" is stored. It is not extended while paused or stopped by a reply; on resume, if the end time has passed the enrollment moves on at once. When the clock is sped up Wait speeds up with it |
| TBD-25 | What else the canvas must satisfy beyond "no dead ends" | **Interpretation**: every step is reachable from Start and can reach some End; Send and Wait have one exit, both yes and no of a Branch are connected; **loops are not allowed**. Reason: a loop would let the same Send step be reached again, which conflicts with "the same step is never sent twice", and could run forever |
| TBD-26 | Whether a live automation can be edited | **Interpretation**: no, the canvas is read-only. To change it, "copy as draft". When it is stopped, enrollments still running are all cancelled (with confirmation), because the step ids recorded by enrollments must stay valid |
| TBD-27 | Where the line for "not yet due" in rule 8 falls | **Interpretation**: due date <= today (Irish date) means due; it can be chased on the due date itself |
| TBD-28 | The exact meaning of the three Branch questions | **Interpretation**: "Has replied?" = the Owner has sent mail since this enrollment began (including ones attached from Unmatched); "Has a commitment?" = there is an active commitment under that Client; "Balance over €1,000?" = the balance under that Client > €1,000.00 (equal counts as no). All use the data at the moment of the decision |
| TBD-29 | How "at most one automated email per day" is counted; what to do after a send fails | **Interpretation**: a day is the Irish date; automated emails whose status that day is sending or sent count, failed and cancelled do not (the Owner did not receive them); counted across all automations and Clients. An enrollment that finally fails becomes failed and shows the reason, and staff can retry, skip this step or end it |
| TBD-30 | The relationship between a Send step's template and `templates/` | **Interpretation**: choosing a template copies the subject and body into the step, which is edited there afterwards; the template file is not changed. `commitment_schedule` cannot be used in an automation (it does not relate to any one commitment); validation reports an error |
| TBD-31 | Whether the same Owner can have two enrollments in the same automation at once | **Interpretation**: no. While the same (automation, Owner, Client) has one in progress (running, held, failed) another cannot be added; after it ends the Owner can be enrolled again (revised per TBD-04, see design-check.md) |
| TBD-32 | A retry beyond Resend's 24-hour idempotency window | **Interpretation (revised, D-14)**: automatic retries all finish within 24 hours of the first attempt. When staff retry manually after more than 24 hours, the send simply goes out again with the same idempotency key (the provider no longer de-duplicates after 24 hours) and the timeline notes "retried after the provider's 24-hour de-duplication window"; there is no confirmation step |
| TBD-33 | Whether rule 9's "08:00 to 20:00" includes 20:00 | **Interpretation**: no. The sending window is 08:00 until before 20:00 (08:00 <= current time < 20:00), and exactly 20:00 does not send. Example: on 2026-11-28 (Saturday) 19:59 can send; 20:00 is postponed to 2026-11-30 (Monday) 08:00 |

---

**Status**: the design decisions are in `design-check.md` and the work breakdown in `../3.coding/tasks.md`. Where this document and the code differ, the code is right.
