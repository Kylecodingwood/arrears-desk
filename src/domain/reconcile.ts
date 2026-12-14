// Reconciling an uploaded file with the ledger: what each row becomes, what
// staff still have to decide, and exactly what to write. Pure: the service
// hands in the file rows and a snapshot of the ledger and writes the plan.
// Preview and commit run this same function; commit compares fingerprints.
import { createHash } from "node:crypto";

import {
  anchorOf,
  groupByName,
  mergeBlockers,
  suggestMerges,
  unitKeyOfAnchor,
  type MergeBlocker,
  type MergeDraft,
  type MergePerson,
  type MergeSnapshot,
  type SuggestionGroup,
} from "./merge";
import type { Cents } from "./money";
import {
  cleanPersonName,
  cleanText,
  clientKey as toClientKey,
  demandRef as toDemandRef,
  developmentKey as toDevelopmentKey,
  normalizeEmail,
  normalizePhone,
  personNameKey,
  unitRef as toUnitRef,
  type Contact,
} from "./normalize";
import { parseNote } from "./notes";
import { parseAmount, parseDate, type DateFormat, type IsoDate } from "./parse";

// ---------------------------------------------------------------- input types

export type FieldName =
  | "client" | "development" | "block" | "unitRef" | "owner1" | "owner2"
  | "email" | "phone" | "address1" | "address2" | "town" | "county" | "postcode"
  | "demandRef" | "demandType" | "period" | "amount" | "paid" | "dueDate" | "notes";

/** Field -> zero-based column index in the file. */
export type ColumnMapping = Partial<Record<FieldName, number>>;

export const REQUIRED_FIELDS: readonly FieldName[] = [
  "client", "development", "unitRef", "owner1", "demandRef", "amount", "dueDate",
];

export type Address = { line1: string; line2: string; town: string; county: string; postcode: string };

export type LedgerSnapshot = {
  clients: Array<{ id: number; name: string; nameKey: string }>;
  developments: Array<{ id: number; clientId: number; name: string; nameKey: string }>;
  units: Array<{ id: number; clientId: number; developmentId: number; unitRef: string; isSold: boolean; archived: boolean }>;
  owners: Array<{
    id: number;
    displayName: string;
    nameKey: string;
    email: string | null;
    emailStatus: "valid" | "invalid" | "missing";
    phone: string | null;
    phoneStatus: "valid" | "invalid" | "missing";
    address: Address | null;
    dnc: boolean;
    deceased: boolean;
  }>;
  /** Current ownerships only (not ended), of Owners that have not been merged away. */
  ownerships: Array<{ unitId: number; ownerId: number; filePosition: 1 | 2 | null }>;
  /** Ended ownerships of Owners that have not been merged away, most recently ended first. */
  endedOwnerships: Array<{ unitId: number; ownerId: number }>;
  receivables: Array<{
    id: number;
    clientId: number;
    unitId: number;
    demandRef: string;
    demandType: string;
    period: string | null;
    amountCents: number;
    paidCents: number;
    dueDate: string;
    notes: string | null;
    disputed: boolean;
  }>;
};

/** A row of the last committed batch, keyed by Demand Ref (skipped rows included). */
export type PrevRow = { clientKey: string; demandRef: string; notes: string };

export type OverrideField = "email" | "phone" | "address" | "dnc" | "deceased" | "disputed";

/** A current (not superseded) staff change. `fileValue` is what the file said when staff changed it. */
export type OverrideSnapshot = {
  id: number;
  ownerId: number | null;
  receivableId: number | null;
  field: OverrideField;
  staffValue: unknown;
  fileValue: unknown;
};

export type DecisionKind = "unit_owner_conflict" | "contact_conflict" | "missing_unit";

/**
 * Staff answers. Choice shapes:
 * - unit_owner_conflict: `{ ownerNameKey }` keeps rows of that owner, `{ skip: true }` skips the Unit's rows
 * - contact_conflict: `{ value: string | null }`: one of the offered values, or null for none of them
 * - missing_unit: `"archive"` or `"keep"` (the default)
 */
export type Decision = { kind: DecisionKind; subjectKey: string; choice: unknown };

export type StoredSuggestion = {
  id: number;
  nameKey: string;
  anchorA: string;
  anchorB: string;
  decision: "pending" | "merge" | "distinct";
};

export type ReconcileInput = {
  rows: string[][];
  mapping: ColumnMapping;
  dateFormat: DateFormat | null;
  existing: LedgerSnapshot;
  prevRows: PrevRow[];
  overrides: OverrideSnapshot[];
  decisions: Decision[];
  suggestions: StoredSuggestion[];
  mergeSnapshot?: MergeSnapshot;
  /** Number of header columns. A row with a different number of cells is skipped. */
  columnCount?: number;
};

// ---------------------------------------------------------------- output types

export type SkipCode =
  | "column_count_mismatch"
  | "missing_client" | "missing_development" | "missing_unit_ref" | "missing_owner" | "missing_demand_ref"
  | "empty_amount" | "ambiguous_amount" | "invalid_amount" | "ambiguous_paid" | "invalid_paid"
  | "empty_date" | "invalid_date" | "ambiguous_date" | "unparseable_date"
  | "conflicting_duplicate" | "unit_scope_conflict" | "demand_ref_other_unit"
  | "unit_owner_not_chosen" | "unit_owner_conflict_skipped";

export type SkipReason = { code: SkipCode; detail?: string };

export const SKIP_REASON_TEXT: Record<SkipCode, string> = {
  column_count_mismatch: "The row has a different number of columns than the header",
  missing_client: "Client is empty",
  missing_development: "Development is empty",
  missing_unit_ref: "Unit Ref is empty",
  missing_owner: "Owner 1 is empty",
  missing_demand_ref: "Demand Ref is empty",
  empty_amount: "Amount is empty",
  ambiguous_amount: "Amount is ambiguous (the decimal point and thousands separator could mean two things)",
  invalid_amount: "Amount is not a number with at most two decimals",
  ambiguous_paid: "Paid is ambiguous (the decimal point and thousands separator could mean two things)",
  invalid_paid: "Paid is not a valid amount",
  empty_date: "Due Date is empty",
  invalid_date: "Due Date does not exist",
  ambiguous_date: "Due Date is ambiguous: the date format has not been confirmed",
  unparseable_date: "Due Date could not be read",
  conflicting_duplicate: "Demand Ref appears more than once with different content",
  unit_scope_conflict: "The same Unit appears under different Developments",
  demand_ref_other_unit: "Demand Ref already belongs to another Unit",
  unit_owner_not_chosen: "Owner 1 is not the owner staff chose for this Unit",
  unit_owner_conflict_skipped: "Staff chose to skip this Unit's rows",
};

export function skipReasonText(r: SkipReason): string {
  return r.detail ? `${SKIP_REASON_TEXT[r.code]}: ${r.detail}` : SKIP_REASON_TEXT[r.code];
}

export type RowOutcome = "create" | "update" | "unchanged" | "deduplicated" | "skipped";

export type Cleaning = { field: string; from: string; to: string };

export type FlagName = "dnc" | "disputed" | "deceased" | "sold";

export type FieldChange = {
  /** What it belongs to: a Demand Ref, an owner name or a unit key. */
  subject: string;
  entity: "receivable" | "owner" | "unit";
  field: string;
  from: unknown;
  to: unknown;
  /** `keep_override`: staff changed it and the file did not. `override_superseded`: the file changed it, so the file wins. */
  kind: "update" | "keep_override" | "override_superseded";
};

export type PreviewRow = {
  rowNumber: number;
  outcome: RowOutcome;
  clientKey: string | null;
  unitRefKey: string | null;
  demandRefKey: string | null;
  cleanings: Cleaning[];
  skipReasons: SkipReason[];
  /** Normalised values (what would be written); null for rows that failed to parse. */
  normalized: Record<string, unknown> | null;
};

export type DecisionItem = {
  kind: DecisionKind;
  subjectKey: string;
  /** How to show the subject: client, unit and owner as written (not normalised). Display only; `subjectKey` identifies it. */
  subject: string;
  /** Unit owner and contact conflicts must be decided before commit; missing Units default to keep. */
  required: boolean;
  choice: unknown;
  /** True when the choice was inferred from what the ledger already holds. */
  inferred: boolean;
  options: unknown[];
  evidence?: UnitOwnerEvidence | ContactEvidence;
};

/** One demand on a Unit, as the file has it. */
export type DemandEvidence = {
  demandRef: string;
  owner: string;
  ownerNameKey: string;
  demandType: string;
  period: string;
  amountCents: number;
};

export type UnitOwnerEvidence = {
  /** Demands of the same type and period that appear more than once on this Unit: the actual clash. */
  sameTypeAndPeriod: DemandEvidence[];
  /** A demand that matches the same owner's demand on another Unit by type, period and amount: maybe a wrong Unit Ref. */
  possibleWrongUnit: Array<{ demandRef: string; owner: string; otherUnitRef: string; otherDemandRef: string }>;
  /** Every demand on the Unit, so staff can see what each choice keeps or skips. */
  unitDemands: DemandEvidence[];
};

export type ContactEvidence = {
  owner: string;
  field: ContactField;
  rows: number[];
  /** Each offered value, how to show it, and the rows it came from. */
  values: Array<{
    value: string;
    display: string;
    rows: number[];
    /** Other people (a different Owner 1 name) whose rows in this file give the same email or phone: a likely typing slip. */
    alsoUsedBy: Array<{ owner: string; unitRef: string }>;
  }>;
};

export type FlagNotice = {
  kind: "set" | "note_removed" | "unattributed_note";
  flag: FlagName;
  subject: string;
  note: string;
  rowNumber: number;
};

export type MergeSuggestionView = {
  nameKey: string;
  anchors: string[];
  pairs: Array<{
    anchorA: string;
    anchorB: string;
    evidence: MergeDraft["evidence"];
    personA: MergePerson;
    personB: MergePerson;
    blockers: MergeBlocker[];
  }>;
};

export type OwnerKey = string; // `id:<n>` for an existing Owner, `new:<anchor>` for one created by this batch

export type Preview = {
  counts: Record<RowOutcome, number>;
  newClients: string[];
  rows: PreviewRow[];
  changes: FieldChange[];
  flags: FlagNotice[];
  unattributedNotes: FlagNotice[];
  noUsableEmail: Array<{ ownerKey: OwnerKey; name: string; reason: "missing" | "invalid" | "no_contact_columns"; raw: string | null }>;
  decisionsRequired: DecisionItem[];
  /** Number of required decisions still without a choice. */
  undecided: number;
  mergeSuggestions: Array<SuggestionGroup<MergeSuggestionView["pairs"][number] & { nameKey: string }>>;
  /** Merges staff already confirmed that cannot run yet, with the reason. */
  blockedMerges: Array<{ anchorA: string; anchorB: string; blockers: MergeBlocker[] }>;
  ownerChanges: Array<{ unitKey: string; ended: Array<{ ownerId: number; name: string }>; started: string[]; soldReleased: boolean }>;
  missingUnits: Array<{ unitKey: string; unitRef: string; owners: string[]; outstandingCents: number }>;
  missingReceivables: Array<{ unitKey: string; demandRef: string }>;
  unarchive: string[];
};

export type PlanEvent = {
  ownerKey: OwnerKey;
  type:
    | "import.owner_created" | "import.field_changed" | "import.override_superseded"
    | "import.flag_set" | "import.ownership_ended" | "import.merged";
  detail: Record<string, unknown>;
};

export type FieldWrite = {
  status: "valid" | "invalid" | "missing";
  value: string | null;
  raw: string | null;
  address: Address | null;
};

export type WritePlan = {
  newClients: Array<{ clientKey: string; name: string }>;
  newDevelopments: Array<{ clientKey: string; developmentKey: string; name: string }>;
  newUnits: Array<{ clientKey: string; unitRef: string; developmentKey: string; block: string | null }>;
  unarchiveUnits: string[];
  archiveUnits: string[];
  owners: Array<{
    ownerKey: OwnerKey;
    existingId: number | null;
    displayName: string;
    nameKey: string;
    /** For an existing Owner only the fields that change are present. */
    email?: FieldWrite;
    phone?: FieldWrite;
    address?: FieldWrite;
  }>;
  ownerMerges: Array<{ keepOwnerId: number; absorbOwnerId: number; anchorA: string; anchorB: string }>;
  ownerFlags: Array<{ ownerKey: OwnerKey; flag: "dnc" | "deceased"; note: string; rowNumber: number }>;
  /** `resume`: the Owner had this Unit before; reopen that ended ownership instead of starting a new one. */
  ownerships: Array<{ unitKey: string; ownerKey: OwnerKey; filePosition: 1 | 2; resume: boolean }>;
  endedOwnerships: Array<{ unitKey: string; ownerId: number }>;
  unitSold: Array<{ unitKey: string; note: string }>;
  unitUnsold: string[];
  receivables: Array<{
    op: "create" | "update";
    existingId: number | null;
    rowNumber: number;
    clientKey: string;
    unitKey: string;
    demandRef: string;
    demandType: string;
    period: string | null;
    amountCents: number;
    paidCents: number;
    dueDate: string;
    notes: string | null;
  }>;
  receivableDisputed: Array<{ demandRef: string; clientKey: string; note: string }>;
  supersededOverrides: number[];
  events: PlanEvent[];
  /** Merge suggestions to insert or touch (`last_seen_batch_id`). */
  suggestions: Array<{ nameKey: string; anchorA: string; anchorB: string; evidence: MergeDraft["evidence"] }>;
  rowOutcomes: Array<{ rowNumber: number; outcome: RowOutcome }>;
};

export type ReconcileResult = { preview: Preview; plan: WritePlan; fingerprint: string };

// ---------------------------------------------------------------- small helpers

export function unitKeyOf(clientKey: string, unitRef: string): string {
  return `${clientKey.replace(/\|/g, " ")}|${unitRef.replace(/\|/g, " ")}`;
}

function centsText(c: number): string {
  const abs = Math.abs(c);
  return `${c < 0 ? "-" : ""}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function addressKey(a: Address | null): string | null {
  if (!a) return null;
  const parts = [a.line1, a.line2, a.town, a.county, a.postcode].map((p) => cleanText(p).toLowerCase());
  return parts.every((p) => p === "") ? null : parts.join(" | ");
}

/** An address as the file wrote it (original case), or the key itself for email and phone. */
function displayOf(a: Address | null, key: string): string {
  if (!a) return key;
  return [a.line1, a.line2, a.town, a.county, a.postcode].map((p) => cleanText(p)).filter((p) => p !== "").join(", ");
}

/** What the file said, for comparing with an override: the value, `!raw` for an unusable value, null when empty. */
function contactFileKey(c: Contact): string | null {
  if (c.status === "ok") return c.value;
  if (c.status === "invalid") return `!${c.raw.replace(/\s+/g, "").toLowerCase()}`;
  return null;
}

function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

export function fingerprint(plan: WritePlan): string {
  return createHash("sha256").update(stableStringify(plan)).digest("hex");
}

const FLAGS: readonly FlagName[] = ["dnc", "disputed", "deceased", "sold"];

function notesFlags(note: string): FlagName[] {
  const p = parseNote(note);
  return FLAGS.filter((f) => p[f]);
}

// ---------------------------------------------------------------- notes and flags

export type FlagDecision = {
  /** Flags the note now says and that should be applied. */
  set: FlagName[];
  /** Flags the previous note said and this one no longer does: never cleared automatically, only reported. */
  vanished: FlagName[];
  /** Set flags that staff had overridden: the file changed, so the file wins and the override ends. */
  supersede: FlagName[];
};

/**
 * Notes drive flags only when the note text changes (TBD-01). If the text is
 * the same as last time nothing happens, whatever staff did since, so a flag
 * staff cleared is not set again. A note that disappears never clears a flag.
 * `prevNote` is null when the Receivable was never seen before.
 */
export function flagChanges(prevNote: string | null, note: string, overridden: FlagName[] = []): FlagDecision {
  const none: FlagDecision = { set: [], vanished: [], supersede: [] };
  if (prevNote !== null && cleanText(prevNote) === cleanText(note)) return none;
  const now = notesFlags(note);
  const before = prevNote === null ? [] : notesFlags(prevNote);
  return {
    set: now,
    vanished: before.filter((f) => !now.includes(f)),
    supersede: now.filter((f) => overridden.includes(f)),
  };
}

export type SkippedNoteRow = {
  rowNumber: number;
  demandRef: string | null;
  note: string;
  prevNote: string | null;
  /** Owner 1 as far as the row says; null when the row has none. */
  owner: { clientKey: string; unitRef: string; nameKey: string } | null;
};

/**
 * A skipped row has no Receivable, but a do-not-contact or deceased note is
 * about the person (rule 4). If the row names an Owner that can be identified
 * the flag applies as usual; otherwise it is listed for staff.
 * `resolve` returns the Owner key and the flags staff have overridden on them.
 */
export function notesFromSkippedRows(
  rows: SkippedNoteRow[],
  resolve: (owner: NonNullable<SkippedNoteRow["owner"]>) => { ownerKey: OwnerKey; overridden: FlagName[] } | null,
): {
  apply: Array<{ ownerKey: OwnerKey; flag: "dnc" | "deceased"; note: string; rowNumber: number; supersede: boolean }>;
  unattributed: Array<{ rowNumber: number; demandRef: string | null; note: string; flags: Array<"dnc" | "deceased"> }>;
} {
  const apply: ReturnType<typeof notesFromSkippedRows>["apply"] = [];
  const unattributed: ReturnType<typeof notesFromSkippedRows>["unattributed"] = [];
  for (const r of rows) {
    const decision = flagChanges(r.prevNote, r.note, []);
    const flags = decision.set.filter((f): f is "dnc" | "deceased" => f === "dnc" || f === "deceased");
    if (flags.length === 0) continue;
    const owner = r.owner ? resolve(r.owner) : null;
    if (!owner) {
      unattributed.push({ rowNumber: r.rowNumber, demandRef: r.demandRef, note: r.note, flags });
      continue;
    }
    for (const flag of flags) {
      apply.push({ ownerKey: owner.ownerKey, flag, note: r.note, rowNumber: r.rowNumber, supersede: owner.overridden.includes(flag) });
    }
  }
  return { apply, unattributed };
}

// ---------------------------------------------------------------- matching

function unitIdOf(existing: LedgerSnapshot, clientKeyStr: string, unit: string): number | null {
  const client = existing.clients.find((c) => c.nameKey === clientKeyStr);
  return (client && existing.units.find((x) => x.clientId === client.id && x.unitRef === unit)?.id) ?? null;
}

function ownersOf(existing: LedgerSnapshot, links: Array<{ ownerId: number }>): Array<{ id: number; nameKey: string }> {
  return links.flatMap((o) => {
    const owner = existing.owners.find((x) => x.id === o.ownerId);
    return owner ? [{ id: owner.id, nameKey: owner.nameKey }] : [];
  });
}

function currentOwnerIdsOnUnit(existing: LedgerSnapshot, clientKeyStr: string, unit: string): Array<{ id: number; nameKey: string }> {
  const unitId = unitIdOf(existing, clientKeyStr, unit);
  return unitId === null ? [] : ownersOf(existing, existing.ownerships.filter((o) => o.unitId === unitId));
}

/** Current Owners of the Unit, then Owners whose ownership of it has ended (most recent first). */
function knownOwnerIdsOnUnit(existing: LedgerSnapshot, clientKeyStr: string, unit: string): Array<{ id: number; nameKey: string }> {
  const unitId = unitIdOf(existing, clientKeyStr, unit);
  if (unitId === null) return [];
  return [
    ...ownersOf(existing, existing.ownerships.filter((o) => o.unitId === unitId)),
    ...ownersOf(existing, existing.endedOwnerships.filter((o) => o.unitId === unitId)),
  ];
}

/**
 * Find the existing Owner for a name on a Unit. By Client + Unit + name key,
 * current owners first, then people whose ownership of that Unit has ended
 * (someone who comes back is the same Owner, rule 3); failing that, by a merge
 * staff confirmed earlier with the same person on another Unit. Never by
 * email (rule 2).
 */
export function matchOwner(
  existing: LedgerSnapshot,
  suggestions: StoredSuggestion[],
  clientKeyStr: string,
  unit: string,
  nameKey: string,
): number | null {
  const direct = knownOwnerIdsOnUnit(existing, clientKeyStr, unit).find((o) => o.nameKey === nameKey);
  if (direct) return direct.id;
  const me = anchorOf(clientKeyStr, unit, nameKey);
  for (const s of suggestions) {
    if (s.decision !== "merge" || (s.anchorA !== me && s.anchorB !== me)) continue;
    const [c, u, n] = (s.anchorA === me ? s.anchorB : s.anchorA).split("|");
    const other = knownOwnerIdsOnUnit(existing, c, u).find((o) => o.nameKey === n);
    if (other) return other.id;
  }
  return null;
}

/**
 * Units in the database that the file does not mention. Only Clients that
 * appear in the file are compared, and a Unit counts as present if any row
 * names it, including rows that were skipped (TBD-08).
 */
export function missingUnits(
  rows: Array<{ clientKey: string | null; unitRefKey: string | null }>,
  existingUnits: Array<{ clientKey: string; unitRef: string; archived: boolean }>,
): string[] {
  const clients = new Set(rows.flatMap((r) => (r.clientKey ? [r.clientKey] : [])));
  const seen = new Set(rows.flatMap((r) => (r.clientKey && r.unitRefKey ? [unitKeyOf(r.clientKey, r.unitRefKey)] : [])));
  return existingUnits
    .filter((u) => !u.archived && clients.has(u.clientKey) && !seen.has(unitKeyOf(u.clientKey, u.unitRef)))
    .map((u) => unitKeyOf(u.clientKey, u.unitRef));
}

// ---------------------------------------------------------------- reconcile

type Norm = {
  rowNumber: number;
  raw: string[];
  clientName: string;
  clientKey: string | null;
  development: string;
  developmentKey: string;
  block: string;
  unitRef: string | null;
  owner1Name: string;
  owner1Key: string;
  owner2Name: string;
  owner2Key: string;
  email: Contact;
  phone: Contact;
  address: Address;
  demandRef: string | null;
  demandType: string;
  period: string;
  amountCents: number | null;
  paidCents: number | null;
  dueDate: IsoDate | null;
  notes: string;
};

type Work = {
  n: Norm;
  skip: SkipReason[];
  duplicateOf: number | null;
  cleanings: Cleaning[];
};

export type ContactField = "email" | "phone" | "address";
const CONTACT_FIELDS: ContactField[] = ["email", "phone", "address"];

type Person = {
  anchor: string;
  unitKey: string;
  clientKey: string;
  unitRef: string;
  nameKey: string;
  name: string;
  ownerRows: Work[];
  position: 1 | 2;
  existingOwnerId: number | null;
  write: Record<ContactField, FieldWrite>;
  fileKeys: Record<ContactField, string | null>;
};

const VALUE_SKIPS = new Set<SkipCode>([
  "empty_amount", "ambiguous_amount", "invalid_amount", "ambiguous_paid", "invalid_paid",
  "empty_date", "invalid_date", "ambiguous_date", "unparseable_date",
]);

const MISSING: FieldWrite = { status: "missing", value: null, raw: null, address: null };

function cell(cells: string[], mapping: ColumnMapping, field: FieldName): string {
  const i = mapping[field];
  return i === undefined ? "" : (cells[i] ?? "");
}

function parseRow(rowNumber: number, raw: string[], mapping: ColumnMapping, format: DateFormat | null): Work {
  const c = (f: FieldName) => cell(raw, mapping, f);
  const skip: SkipReason[] = [];
  const cleanings: Cleaning[] = [];

  const clientName = cleanText(c("client"));
  const development = cleanText(c("development"));
  const unitRefText = toUnitRef(c("unitRef"));
  const demand = toDemandRef(c("demandRef"));
  const owner1Raw = c("owner1");
  const owner2Raw = c("owner2");

  if (clientName === "") skip.push({ code: "missing_client" });
  if (development === "") skip.push({ code: "missing_development" });
  if (unitRefText === "") skip.push({ code: "missing_unit_ref" });
  if (cleanText(owner1Raw) === "") skip.push({ code: "missing_owner" });
  if (demand === "") skip.push({ code: "missing_demand_ref" });

  const amount = parseAmount(c("amount"));
  if (!amount.ok) skip.push({ code: amount.reason, detail: c("amount").trim() || undefined });

  let paidCents: number | null = 0;
  const paidText = c("paid");
  if (paidText.trim() !== "") {
    const paid = parseAmount(paidText);
    if (!paid.ok) {
      paidCents = null;
      skip.push({ code: paid.reason === "ambiguous_amount" ? "ambiguous_paid" : "invalid_paid", detail: paidText.trim() });
    } else if (paid.cents < 0) {
      paidCents = null;
      skip.push({ code: "invalid_paid", detail: paidText.trim() });
    } else paidCents = paid.cents;
  }

  const date = parseDate(c("dueDate"), format);
  if (!date.ok) skip.push({ code: date.reason, detail: c("dueDate").trim() || undefined });

  const email = normalizeEmail(c("email"));
  const phone = normalizePhone(c("phone"));

  const note = (field: string, from: string, to: string) => {
    if (from.trim() !== to) cleanings.push({ field, from: from.trim(), to });
  };
  note("unitRef", c("unitRef"), unitRefText);
  note("demandRef", c("demandRef"), demand);
  const owner1Name = cleanPersonName(owner1Raw);
  const owner2Name = cleanPersonName(owner2Raw);
  note("owner1", owner1Raw, owner1Name);
  note("owner2", owner2Raw, owner2Name);
  if (email.status === "ok") note("email", c("email"), email.value ?? "");
  if (amount.ok) note("amount", c("amount"), centsText(amount.cents));
  if (date.ok) note("dueDate", c("dueDate"), date.date);

  return {
    skip,
    duplicateOf: null,
    cleanings,
    n: {
      rowNumber,
      raw,
      clientName,
      clientKey: clientName === "" ? null : toClientKey(clientName),
      development,
      developmentKey: toDevelopmentKey(development),
      block: cleanText(c("block")),
      unitRef: unitRefText === "" ? null : unitRefText,
      owner1Name,
      owner1Key: personNameKey(owner1Name),
      owner2Name,
      owner2Key: personNameKey(owner2Name),
      email,
      phone,
      address: {
        line1: cleanText(c("address1")),
        line2: cleanText(c("address2")),
        town: cleanText(c("town")),
        county: cleanText(c("county")),
        postcode: cleanText(c("postcode")),
      },
      demandRef: demand === "" ? null : demand,
      demandType: cleanText(c("demandType")),
      period: cleanText(c("period")),
      amountCents: amount.ok ? amount.cents : null,
      paidCents,
      dueDate: date.ok ? date.date : null,
      notes: c("notes"),
    },
  };
}

function contentOf(n: Norm): Record<string, unknown> {
  return {
    unitRef: n.unitRef,
    development: n.developmentKey,
    block: n.block,
    owner1: n.owner1Key,
    owner2: n.owner2Key,
    email: contactFileKey(n.email),
    phone: contactFileKey(n.phone),
    address: addressKey(n.address),
    demandType: n.demandType,
    period: n.period,
    amount: n.amountCents,
    paid: n.paidCents,
    dueDate: n.dueDate,
    notes: cleanText(n.notes),
  };
}

function groupBy<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const it of items) m.set(key(it), [...(m.get(key(it)) ?? []), it]);
  return m;
}

function decisionFor(decisions: Decision[], kind: DecisionKind, subjectKey: string): unknown {
  return decisions.find((d) => d.kind === kind && d.subjectKey === subjectKey)?.choice;
}

function existingFieldKey(o: LedgerSnapshot["owners"][number], f: ContactField): string | null {
  return f === "email" ? o.email : f === "phone" ? o.phone : addressKey(o.address);
}

export function reconcile(input: ReconcileInput): ReconcileResult {
  const { mapping, existing, decisions, suggestions } = input;
  const mergeSnapshot: MergeSnapshot = input.mergeSnapshot ?? { history: {}, currentUnitIds: {} };

  // ---- 1. parse every row. Row numbers match the file: the header is row 1.
  const work: Work[] = input.rows.map((cells, i) => {
    const w = parseRow(i + 2, cells, mapping, input.dateFormat);
    if (input.columnCount !== undefined && cells.length !== input.columnCount) {
      w.skip.unshift({ code: "column_count_mismatch", detail: `${cells.length} instead of ${input.columnCount}` });
    }
    return w;
  });

  // ---- 2. same Demand Ref more than once in the file
  const clean = work.filter((w) => w.skip.length === 0);
  for (const group of groupBy(clean, (w) => `${w.n.clientKey}|${w.n.demandRef}`).values()) {
    if (group.length < 2) continue;
    const first = contentOf(group[0].n);
    const differing = new Set<string>();
    for (const w of group.slice(1)) {
      const c = contentOf(w.n);
      for (const k of Object.keys(first)) if (stableStringify(first[k]) !== stableStringify(c[k])) differing.add(k);
    }
    if (differing.size === 0) {
      for (const w of group.slice(1)) w.duplicateOf = group[0].n.rowNumber;
    } else {
      for (const w of group) w.skip.push({ code: "conflicting_duplicate", detail: [...differing].join(", ") });
    }
  }

  // ---- 3. one Unit under two Developments, or a Demand Ref owned by another Unit
  const clientByKey = new Map(existing.clients.map((c) => [c.nameKey, c]));
  /** A Client's name as written in the file, else as on record: for display only. */
  const clientNameOf = (ck: string): string =>
    work.find((w) => w.n.clientKey === ck && w.n.clientName !== "")?.n.clientName ?? clientByKey.get(ck)?.name ?? ck;
  const unitById = new Map(existing.units.map((u) => [u.id, u]));
  const existingUnitOf = (clientKeyStr: string, unit: string) => {
    const c = clientByKey.get(clientKeyStr);
    return c ? existing.units.find((u) => u.clientId === c.id && u.unitRef === unit) : undefined;
  };
  const existingReceivable = (clientKeyStr: string, demand: string) => {
    const c = clientByKey.get(clientKeyStr);
    return c ? existing.receivables.find((r) => r.clientId === c.id && r.demandRef === demand) : undefined;
  };

  const live = () => work.filter((w) => w.skip.length === 0);
  for (const group of groupBy(live(), (w) => unitKeyOf(w.n.clientKey!, w.n.unitRef!)).values()) {
    const devs = new Set(group.map((w) => w.n.developmentKey));
    if (devs.size > 1) {
      for (const w of group) w.skip.push({ code: "unit_scope_conflict", detail: group.map((x) => x.n.development).join(" / ") });
    }
  }
  for (const w of live()) {
    const rec = existingReceivable(w.n.clientKey!, w.n.demandRef!);
    const unit = rec && unitById.get(rec.unitId);
    if (unit && unit.unitRef !== w.n.unitRef) {
      w.skip.push({ code: "demand_ref_other_unit", detail: unit.unitRef });
    }
  }

  // ---- 4. Owner 1 disagreeing inside one Unit
  const decisionItems: DecisionItem[] = [];
  const unitGroups = () => groupBy(live(), (w) => unitKeyOf(w.n.clientKey!, w.n.unitRef!));
  for (const [unitKey, rows] of unitGroups()) {
    const candidates = [...new Map(rows.map((w) => [w.n.owner1Key, w.n.owner1Name])).entries()];
    if (candidates.length < 2) continue;
    const [clientKeyStr, unit] = unitKey.split("|");
    const stored = decisionFor(decisions, "unit_owner_conflict", unitKey) as { ownerNameKey?: string; skip?: true } | undefined;
    let choice: { ownerNameKey?: string; skip?: true } | null = stored ?? null;
    let inferred = false;
    if (!choice) {
      const current = currentOwnerIdsOnUnit(existing, clientKeyStr, unit);
      const known = candidates.find(([k]) => current.some((o) => o.nameKey === k));
      if (known) {
        choice = { ownerNameKey: known[0] };
        inferred = true;
      }
    }
    // One entry per Demand Ref: a duplicated row in the file is the same demand, not a clash.
    const demands = [...new Map(rows.map((w) => [w.n.demandRef!, w])).values()];
    const demandOf = (w: Work): DemandEvidence => ({
      demandRef: w.n.demandRef!, owner: w.n.owner1Name, ownerNameKey: w.n.owner1Key,
      demandType: w.n.demandType, period: w.n.period, amountCents: w.n.amountCents!,
    });
    const byTypeAndPeriod = groupBy(demands, (w) => `${w.n.demandType.toLowerCase()}|${w.n.period}`);
    const evidence: UnitOwnerEvidence = {
      sameTypeAndPeriod: [...byTypeAndPeriod.values()].filter((g) => g.length > 1).flat().map(demandOf),
      possibleWrongUnit: demands.flatMap((w) =>
        [...new Map(live()
          .filter((o) => o.n.clientKey === w.n.clientKey && o.n.unitRef !== w.n.unitRef && o.n.owner1Key === w.n.owner1Key
            && o.n.demandType.toLowerCase() === w.n.demandType.toLowerCase() && o.n.period === w.n.period && o.n.amountCents === w.n.amountCents)
          .map((o) => [o.n.demandRef!, o])).values()]
          .map((o) => ({ demandRef: w.n.demandRef!, owner: w.n.owner1Name, otherUnitRef: o.n.unitRef!, otherDemandRef: o.n.demandRef! })),
      ),
      unitDemands: demands.map(demandOf),
    };
    decisionItems.push({
      kind: "unit_owner_conflict",
      subjectKey: unitKey,
      subject: `${clientNameOf(clientKeyStr)} / ${unit}`,
      required: true,
      choice,
      inferred,
      options: candidates.map(([nameKey, name]) => ({ ownerNameKey: nameKey, name })),
      evidence,
    });
    if (choice?.skip) {
      for (const w of rows) w.skip.push({ code: "unit_owner_conflict_skipped" });
    } else if (choice?.ownerNameKey) {
      for (const w of rows) if (w.n.owner1Key !== choice.ownerNameKey) w.skip.push({ code: "unit_owner_not_chosen", detail: w.n.owner1Name });
    }
  }

  // ---- 5. development names, new clients
  const devNames = new Map<string, string>();
  for (const [k, rows] of groupBy(work.filter((w) => w.n.clientKey && w.n.developmentKey), (w) => `${w.n.clientKey}|${w.n.developmentKey}`)) {
    const [ck, dk] = k.split("|");
    const c = clientByKey.get(ck);
    const known = c && existing.developments.find((d) => d.clientId === c.id && d.nameKey === dk);
    if (known) {
      devNames.set(k, known.name);
      continue;
    }
    const counts = new Map<string, number>();
    for (const w of rows) counts.set(w.n.development, (counts.get(w.n.development) ?? 0) + 1);
    devNames.set(k, [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0]);
  }
  for (const w of work) {
    if (w.n.clientKey && w.n.developmentKey) {
      const name = devNames.get(`${w.n.clientKey}|${w.n.developmentKey}`)!;
      if (w.n.development !== name) w.cleanings.push({ field: "development", from: w.n.development, to: name });
    }
  }

  // ---- 6. people on each Unit and their contact details
  const active = live();
  const allNamesByUnit = new Map<string, Set<string>>();
  for (const w of work) {
    if (!w.n.clientKey || !w.n.unitRef) continue;
    const set = allNamesByUnit.get(unitKeyOf(w.n.clientKey, w.n.unitRef)) ?? new Set<string>();
    for (const k of [w.n.owner1Key, w.n.owner2Key]) if (k) set.add(k);
    allNamesByUnit.set(unitKeyOf(w.n.clientKey, w.n.unitRef), set);
  }

  const people: Person[] = [];
  for (const [unitKey, rows] of groupBy(active, (w) => unitKeyOf(w.n.clientKey!, w.n.unitRef!))) {
    const [clientKeyStr, unit] = unitKey.split("|");
    const byName = new Map<string, Person>();
    const person = (key: string, name: string, owner1: boolean): Person => {
      let p = byName.get(key);
      if (!p) {
        p = {
          anchor: anchorOf(clientKeyStr, unit, key),
          unitKey, clientKey: clientKeyStr, unitRef: unit, nameKey: key, name,
          ownerRows: [], position: owner1 ? 1 : 2,
          existingOwnerId: matchOwner(existing, suggestions, clientKeyStr, unit, key),
          write: { email: MISSING, phone: MISSING, address: MISSING },
          fileKeys: { email: null, phone: null, address: null },
        };
        byName.set(key, p);
      } else if (owner1) p.position = 1;
      return p;
    };
    for (const w of rows) {
      person(w.n.owner1Key, w.n.owner1Name, true).ownerRows.push(w);
      if (w.n.owner2Key && w.n.owner2Key !== w.n.owner1Key) person(w.n.owner2Key, w.n.owner2Name, false);
    }

    for (const p of byName.values()) {
      if (p.ownerRows.length === 0) continue;
      const owner = p.existingOwnerId === null ? undefined : existing.owners.find((o) => o.id === p.existingOwnerId);
      // Anyone else in the whole file (any Client) giving this email or phone, for the evidence only.
      const othersUsing = (f: "email" | "phone", value: string, nameKey: string) => [
        ...new Map(work
          .filter((w) => w.n.owner1Key && w.n.owner1Key !== nameKey && w.n[f].status === "ok" && w.n[f].value === value)
          .map((w) => [`${w.n.owner1Key}|${w.n.unitRef ?? ""}`, { owner: w.n.owner1Name, unitRef: w.n.unitRef ?? "" }])).values(),
      ];
      // Contact details also count from rows skipped only for a bad amount or date: the person is still identified.
      const contactRows = work.filter(
        (w) => w.n.clientKey === clientKeyStr && w.n.unitRef === unit && w.n.owner1Key === p.nameKey && w.skip.every((r) => VALUE_SKIPS.has(r.code)),
      );
      for (const f of CONTACT_FIELDS) {
        const valid = new Map<string, Address | null>();
        let invalidRaw: string | null = null;
        let fileKey: string | null = null;
        const rowsWith = new Map<string, number[]>();
        const seen = (k: string, row: number) => rowsWith.set(k, [...(rowsWith.get(k) ?? []), row]);
        for (const w of contactRows) {
          const c = f === "address" ? null : (f === "email" ? w.n.email : w.n.phone);
          if (c) {
            if (c.status === "ok") {
              valid.set(c.value!, null);
              seen(c.value!, w.n.rowNumber);
            }
            else if (c.status === "invalid") invalidRaw ??= cleanText(c.raw);
            fileKey ??= contactFileKey(c);
          } else {
            const k = addressKey(w.n.address);
            if (k) {
              valid.set(k, w.n.address);
              seen(k, w.n.rowNumber);
            }
            fileKey ??= k;
          }
        }
        const keys = [...valid.keys()];
        let chosen: string | null | undefined = keys.length === 1 ? keys[0] : undefined;
        if (keys.length > 1) {
          const subjectKey = `${unitKey}|${p.nameKey}|${f}`;
          const stored = decisionFor(decisions, "contact_conflict", subjectKey) as { value: string | null } | undefined;
          let choice: unknown = stored ?? null;
          let inferred = false;
          const values = keys.map((k) => ({
            value: k,
            display: displayOf(valid.get(k) ?? null, k),
            rows: rowsWith.get(k) ?? [],
            alsoUsedBy: f === "address" ? [] : othersUsing(f, k, p.nameKey),
          }));
          // The value already on record is suggested, unless another person in the file also gives it:
          // then the record itself may hold the slip, so staff choose.
          const current = owner ? existingFieldKey(owner, f) : null;
          const currentShared = values.some((v) => v.value === current && v.alsoUsedBy.length > 0);
          if (!stored && current !== null && keys.includes(current) && !currentShared) {
            choice = { value: current };
            inferred = true;
          }
          decisionItems.push({
            kind: "contact_conflict",
            subjectKey,
            subject: [clientNameOf(p.clientKey), unit, p.name, f].join(" / "),
            required: true,
            choice,
            inferred,
            options: keys.map((k) => ({ value: k })),
            evidence: {
              owner: p.name,
              field: f,
              rows: contactRows.map((w) => w.n.rowNumber),
              values,
            } satisfies ContactEvidence,
          });
          chosen = choice === null ? undefined : (choice as { value: string | null }).value;
          if (chosen !== undefined) fileKey = chosen;
        }
        if (chosen !== undefined && chosen !== null) {
          p.write[f] = { status: "valid", value: chosen, raw: chosen, address: valid.get(chosen) ?? null };
        } else if (chosen === undefined && keys.length > 1) {
          p.write[f] = MISSING; // undecided: commit is blocked until staff choose
        } else if (invalidRaw !== null && chosen === undefined) {
          p.write[f] = { status: "invalid", value: null, raw: invalidRaw, address: null };
        }
        p.fileKeys[f] = fileKey;
      }
    }
    people.push(...byName.values());
  }

  // ---- 7. who is the same person: merges staff confirmed, and new suggestions
  const mergePerson = (p: Person): MergePerson => ({
    anchor: p.anchor, nameKey: p.nameKey, name: p.name,
    clientName: clientByKey.get(p.clientKey)?.name ?? p.ownerRows[0]?.n.clientName ?? p.clientKey,
    unitRef: p.unitRef, ownerId: p.existingOwnerId, inFile: true,
    email: p.write.email.value, phone: p.write.phone.value, address: addressKey(p.write.address.address),
  });
  const mergePeople: MergePerson[] = people.map(mergePerson);
  for (const o of existing.ownerships) {
    const unit = unitById.get(o.unitId);
    const owner = existing.owners.find((x) => x.id === o.ownerId);
    const client = unit && existing.clients.find((c) => c.id === unit.clientId);
    if (!unit || !owner || !client) continue;
    mergePeople.push({
      anchor: anchorOf(client.nameKey, unit.unitRef, owner.nameKey), nameKey: owner.nameKey, name: owner.displayName,
      clientName: client.name, unitRef: unit.unitRef, ownerId: owner.id, inFile: false,
      email: owner.email, phone: owner.phone, address: addressKey(owner.address),
    });
  }
  const drafts = suggestMerges(mergePeople);
  const storedByPair = new Map(suggestions.map((s) => [`${s.anchorA}\u0000${s.anchorB}`, s]));

  const parent = new Map<string, string>();
  const find = (a: string): string => {
    let r = a;
    while ((parent.get(r) ?? r) !== r) r = parent.get(r)!;
    parent.set(a, r);
    return r;
  };
  const rootOwner = new Map<string, number | null>();
  for (const p of mergePeople) {
    parent.set(p.anchor, p.anchor);
    rootOwner.set(p.anchor, p.ownerId);
  }
  const ownerMerges: WritePlan["ownerMerges"] = [];
  const blockedMerges: Preview["blockedMerges"] = [];
  for (const s of [...suggestions].filter((x) => x.decision === "merge").sort((a, b) => (a.anchorA + a.anchorB < b.anchorA + b.anchorB ? -1 : 1))) {
    if (!parent.has(s.anchorA) || !parent.has(s.anchorB)) continue;
    const ra = find(s.anchorA);
    const rb = find(s.anchorB);
    if (ra === rb) continue;
    const ia = rootOwner.get(ra) ?? null;
    const ib = rootOwner.get(rb) ?? null;
    let keep = ia ?? ib;
    if (ia !== null && ib !== null && ia !== ib) {
      keep = Math.min(ia, ib);
      const absorb = Math.max(ia, ib);
      const blockers = mergeBlockers({ ownerId: keep }, { ownerId: absorb }, mergeSnapshot);
      if (blockers.length > 0) {
        blockedMerges.push({ anchorA: s.anchorA, anchorB: s.anchorB, blockers });
        continue;
      }
      ownerMerges.push({ keepOwnerId: keep, absorbOwnerId: absorb, anchorA: s.anchorA, anchorB: s.anchorB });
    }
    parent.set(rb, ra);
    rootOwner.set(ra, keep);
  }

  const ownerKeyOfAnchor = new Map<string, OwnerKey>();
  const newKeyByRoot = new Map<string, string>();
  for (const p of people) {
    const root = find(p.anchor);
    const id = rootOwner.get(root) ?? null;
    if (id !== null) ownerKeyOfAnchor.set(p.anchor, `id:${id}`);
    else {
      const members = people.filter((x) => find(x.anchor) === root).map((x) => x.anchor).sort();
      newKeyByRoot.set(root, `new:${members[0]}`);
      ownerKeyOfAnchor.set(p.anchor, `new:${members[0]}`);
    }
  }
  const ownerKeyOf = (p: Person) => ownerKeyOfAnchor.get(p.anchor)!;
  const existingIdOfKey = (k: OwnerKey) => (k.startsWith("id:") ? Number.parseInt(k.slice(3), 10) : null);

  // New suggestions: only pairs staff have not decided yet.
  const pending = drafts.filter((d) => {
    const s = storedByPair.get(`${d.anchorA}\u0000${d.anchorB}`);
    return !s || s.decision === "pending";
  });
  const viewPairs = pending.map((d) => ({
    nameKey: d.nameKey,
    anchorA: d.anchorA,
    anchorB: d.anchorB,
    evidence: d.evidence,
    personA: d.personA,
    personB: d.personB,
    blockers: d.personA.ownerId !== null && d.personB.ownerId !== null && d.personA.ownerId !== d.personB.ownerId
      ? mergeBlockers({ ownerId: Math.min(d.personA.ownerId, d.personB.ownerId) }, { ownerId: Math.max(d.personA.ownerId, d.personB.ownerId) }, mergeSnapshot)
      : [],
  }));

  // ---- 8. overrides, flags, field changes
  const events: PlanEvent[] = [];
  const changes: FieldChange[] = [];
  const supersededOverrides = new Set<number>();
  const ownerOverrides = (ownerId: number | null) => input.overrides.filter((o) => ownerId !== null && o.ownerId === ownerId);
  const prevByDemand = new Map(input.prevRows.map((p) => [`${p.clientKey}|${p.demandRef}`, p.notes]));

  // Owners to write: one per component.
  type PlanOwner = WritePlan["owners"][number];
  const planOwners = new Map<OwnerKey, PlanOwner>();
  const ownerFirstRow = new Map<OwnerKey, number>();
  const ownerChangeCount = new Map<OwnerKey, number>();
  const bump = (k: OwnerKey) => ownerChangeCount.set(k, (ownerChangeCount.get(k) ?? 0) + 1);

  const fileValuesOfOwner = (key: OwnerKey, f: ContactField): Set<string | null> =>
    new Set(people.filter((x) => ownerKeyOf(x) === key && x.write[f].status === "valid").map((x) => x.write[f].value));

  for (const p of [...people].sort((a, b) => (a.anchor < b.anchor ? -1 : 1))) {
    const key = ownerKeyOf(p);
    const id = existingIdOfKey(key);
    const owner = id === null ? undefined : existing.owners.find((o) => o.id === id);
    let po = planOwners.get(key);
    const hasContact = p.ownerRows.length > 0;
    if (!po) {
      po = { ownerKey: key, existingId: id, displayName: owner?.displayName ?? p.name, nameKey: owner?.nameKey ?? p.nameKey };
      planOwners.set(key, po);
      if (!owner) {
        events.push({ ownerKey: key, type: "import.owner_created", detail: { name: p.name } });
        for (const f of CONTACT_FIELDS) po[f] = p.write[f];
      }
    } else if (!owner) {
      for (const f of CONTACT_FIELDS) if (po[f]?.status !== "valid" && p.write[f].status !== "missing") po[f] = p.write[f];
    }
    if (owner && hasContact) {
      const ovs = ownerOverrides(owner.id);
      for (const f of CONTACT_FIELDS) {
        const w = p.write[f];
        if (w.status !== "valid" || po[f]) continue;
        const ov = ovs.find((o) => o.field === f);
        const cur = existingFieldKey(owner, f);
        if (ov) {
          if (ov.fileValue === p.fileKeys[f] || (ov.fileValue ?? null) === (p.fileKeys[f] ?? null)) {
            changes.push({ subject: owner.displayName, entity: "owner", field: f, from: cur, to: w.value, kind: "keep_override" });
          } else {
            po[f] = w;
            supersededOverrides.add(ov.id);
            changes.push({ subject: owner.displayName, entity: "owner", field: f, from: cur, to: w.value, kind: "override_superseded" });
            events.push({ ownerKey: key, type: "import.override_superseded", detail: { field: f, from: cur, to: w.value } });
            bump(key);
          }
        } else if (w.value !== cur && !fileValuesOfOwner(key, f).has(cur)) {
          // (A person on several Units shows up with one value per Unit; the Owner keeps any of them.)
          po[f] = w;
          changes.push({ subject: owner.displayName, entity: "owner", field: f, from: cur, to: w.value, kind: "update" });
          events.push({ ownerKey: key, type: "import.field_changed", detail: { field: f, from: cur, to: w.value } });
          bump(key);
        }
      }
    }
    for (const r of p.ownerRows) if (!ownerFirstRow.has(key) || r.n.rowNumber < ownerFirstRow.get(key)!) ownerFirstRow.set(key, r.n.rowNumber);
  }
  const ownerOfRow = (w: Work): Person => people.find((p) => p.unitKey === unitKeyOf(w.n.clientKey!, w.n.unitRef!) && p.nameKey === w.n.owner1Key)!;

  const flagNotices: FlagNotice[] = [];
  const ownerFlags: WritePlan["ownerFlags"] = [];
  const receivableDisputed: WritePlan["receivableDisputed"] = [];
  const unitSold: WritePlan["unitSold"] = [];
  const receivables: WritePlan["receivables"] = [];
  const rowUpdated = new Set<number>();

  for (const w of active.filter((x) => x.duplicateOf === null)) {
    const n = w.n;
    const unitKey = unitKeyOf(n.clientKey!, n.unitRef!);
    const p = ownerOfRow(w);
    const key = ownerKeyOf(p);
    const ownerId = existingIdOfKey(key);
    const eu = existingUnitOf(n.clientKey!, n.unitRef!);
    const rec = existingReceivable(n.clientKey!, n.demandRef!);

    // receivable fields: the file wins (staff cannot edit these)
    const next = {
      demandType: n.demandType,
      period: n.period === "" ? null : n.period,
      amountCents: n.amountCents!,
      paidCents: n.paidCents!,
      dueDate: n.dueDate as string,
      notes: n.notes === "" ? null : n.notes,
    };
    let differs = !rec;
    if (rec) {
      for (const f of ["demandType", "period", "amountCents", "paidCents", "dueDate", "notes"] as const) {
        const before = f === "notes" ? (rec.notes ?? null) : rec[f];
        if (stableStringify(before) !== stableStringify(next[f])) {
          differs = true;
          changes.push({ subject: n.demandRef!, entity: "receivable", field: f, from: before, to: next[f], kind: "update" });
          events.push({ ownerKey: key, type: "import.field_changed", detail: { demandRef: n.demandRef, field: f, from: before, to: next[f] } });
        }
      }
    }
    receivables.push({
      op: rec ? "update" : "create", existingId: rec?.id ?? null, rowNumber: n.rowNumber,
      clientKey: n.clientKey!, unitKey, demandRef: n.demandRef!, ...next,
    });
    if (differs) rowUpdated.add(n.rowNumber);

    // flags from the note
    const prev = prevByDemand.get(`${n.clientKey}|${n.demandRef}`) ?? rec?.notes ?? null;
    const ovs = ownerOverrides(ownerId);
    const recOv = rec ? input.overrides.filter((o) => o.receivableId === rec.id) : [];
    const overridden: FlagName[] = [
      ...ovs.filter((o) => o.field === "dnc" || o.field === "deceased").map((o) => o.field as FlagName),
      ...recOv.filter((o) => o.field === "disputed").map(() => "disputed" as FlagName),
    ];
    const fc = flagChanges(prev, n.notes, overridden);
    const owner = ownerId === null ? undefined : existing.owners.find((o) => o.id === ownerId);
    const supersedeFor = (field: OverrideField, list: OverrideSnapshot[]) => {
      const ov = list.find((o) => o.field === field);
      if (ov && !supersededOverrides.has(ov.id)) {
        supersededOverrides.add(ov.id);
        events.push({ ownerKey: key, type: "import.override_superseded", detail: { field, note: n.notes } });
      }
    };
    for (const flag of fc.set) {
      const notice = (kind: FlagNotice["kind"]): FlagNotice => ({ kind, flag, subject: flag === "sold" ? unitKey : flag === "disputed" ? n.demandRef! : p.name, note: n.notes, rowNumber: n.rowNumber });
      if (flag === "dnc" || flag === "deceased") {
        const already = owner ? (flag === "dnc" ? owner.dnc : owner.deceased) : false;
        if (fc.supersede.includes(flag)) supersedeFor(flag, ovs);
        if (!already || fc.supersede.includes(flag)) {
          if (!ownerFlags.some((f) => f.ownerKey === key && f.flag === flag)) {
            ownerFlags.push({ ownerKey: key, flag, note: n.notes, rowNumber: n.rowNumber });
            events.push({ ownerKey: key, type: "import.flag_set", detail: { flag, note: n.notes } });
            flagNotices.push(notice("set"));
            rowUpdated.add(n.rowNumber);
          }
        }
      } else if (flag === "disputed") {
        if (fc.supersede.includes(flag)) supersedeFor(flag, recOv);
        if (!rec?.disputed || fc.supersede.includes(flag)) {
          receivableDisputed.push({ demandRef: n.demandRef!, clientKey: n.clientKey!, note: n.notes });
          events.push({ ownerKey: key, type: "import.flag_set", detail: { flag, note: n.notes, demandRef: n.demandRef } });
          flagNotices.push(notice("set"));
          rowUpdated.add(n.rowNumber);
        }
      } else if (!eu?.isSold || false) {
        if (!unitSold.some((u) => u.unitKey === unitKey)) {
          unitSold.push({ unitKey, note: n.notes });
          events.push({ ownerKey: key, type: "import.flag_set", detail: { flag, note: n.notes, unit: unitKey } });
          flagNotices.push(notice("set"));
          rowUpdated.add(n.rowNumber);
        }
      }
    }
    for (const flag of fc.vanished) {
      flagNotices.push({ kind: "note_removed", flag, subject: flag === "sold" ? unitKey : flag === "disputed" ? n.demandRef! : p.name, note: n.notes, rowNumber: n.rowNumber });
    }
  }

  // contact changes on an Owner count as an update of their first row
  for (const [key, count] of ownerChangeCount) {
    const r = ownerFirstRow.get(key);
    if (count > 0 && r !== undefined) rowUpdated.add(r);
  }

  // Notes on skipped rows still reach the person they name.
  const skippedRows: SkippedNoteRow[] = work
    .filter((w) => w.skip.length > 0 && w.n.notes.trim() !== "")
    .map((w) => ({
      rowNumber: w.n.rowNumber,
      demandRef: w.n.demandRef,
      note: w.n.notes,
      prevNote: w.n.clientKey && w.n.demandRef ? (prevByDemand.get(`${w.n.clientKey}|${w.n.demandRef}`) ?? existingReceivable(w.n.clientKey, w.n.demandRef)?.notes ?? null) : null,
      owner: w.n.clientKey && w.n.unitRef && w.n.owner1Key ? { clientKey: w.n.clientKey, unitRef: w.n.unitRef, nameKey: w.n.owner1Key } : null,
    }));
  const skippedNotes = notesFromSkippedRows(skippedRows, (o) => {
    const inFile = people.find((p) => p.unitKey === unitKeyOf(o.clientKey, o.unitRef) && p.nameKey === o.nameKey);
    const id = inFile ? inFile.existingOwnerId : matchOwner(existing, suggestions, o.clientKey, o.unitRef, o.nameKey);
    // A skipped row cannot create an Owner; only people who exist or are created by other rows count.
    const key: OwnerKey | null = inFile ? ownerKeyOf(inFile) : id !== null ? `id:${id}` : null;
    if (!key) return null;
    const oid = existingIdOfKey(key);
    return { ownerKey: key, overridden: ownerOverrides(oid).filter((x) => x.field === "dnc" || x.field === "deceased").map((x) => x.field as FlagName) };
  });
  for (const a of skippedNotes.apply) {
    const oid = existingIdOfKey(a.ownerKey);
    const owner = oid === null ? undefined : existing.owners.find((o) => o.id === oid);
    const already = owner ? (a.flag === "dnc" ? owner.dnc : owner.deceased) : false;
    if (a.supersede) {
      const ov = ownerOverrides(oid).find((o) => o.field === a.flag);
      if (ov) supersededOverrides.add(ov.id);
    }
    if ((already && !a.supersede) || ownerFlags.some((f) => f.ownerKey === a.ownerKey && f.flag === a.flag)) continue;
    ownerFlags.push({ ownerKey: a.ownerKey, flag: a.flag, note: a.note, rowNumber: a.rowNumber });
    events.push({ ownerKey: a.ownerKey, type: "import.flag_set", detail: { flag: a.flag, note: a.note, skippedRow: a.rowNumber } });
    flagNotices.push({ kind: "set", flag: a.flag, subject: owner?.displayName ?? a.ownerKey, note: a.note, rowNumber: a.rowNumber });
  }
  const unattributedNotes: FlagNotice[] = skippedNotes.unattributed.flatMap((u) =>
    u.flags.map((flag) => ({ kind: "unattributed_note" as const, flag, subject: u.demandRef ?? "", note: u.note, rowNumber: u.rowNumber })),
  );

  // ---- 9. ownerships and owner changes
  const ownerships: WritePlan["ownerships"] = [];
  const endedOwnerships: WritePlan["endedOwnerships"] = [];
  const unitUnsold: string[] = [];
  const ownerChanges: Preview["ownerChanges"] = [];
  for (const unitKey of unitGroups().keys()) {
    const unitPeople = people.filter((p) => p.unitKey === unitKey);
    const [clientKeyStr, unit] = unitKey.split("|");
    const eu = existingUnitOf(clientKeyStr, unit);
    const currentOwners = eu ? existing.ownerships.filter((o) => o.unitId === eu.id) : [];
    const keysHere = new Set(unitPeople.map(ownerKeyOf));
    const started: string[] = [];
    for (const p of unitPeople) {
      const id = existingIdOfKey(ownerKeyOf(p));
      if (id !== null && currentOwners.some((o) => o.ownerId === id)) continue;
      const resume = !!eu && id !== null && existing.endedOwnerships.some((o) => o.unitId === eu.id && o.ownerId === id);
      ownerships.push({ unitKey, ownerKey: ownerKeyOf(p), filePosition: p.position, resume });
      if (eu) started.push(p.name);
    }
    const ended: Array<{ ownerId: number; name: string }> = [];
    const names = allNamesByUnit.get(unitKey) ?? new Set<string>();
    for (const o of currentOwners) {
      const owner = existing.owners.find((x) => x.id === o.ownerId);
      if (!owner || names.has(owner.nameKey) || keysHere.has(`id:${o.ownerId}`)) continue;
      ended.push({ ownerId: o.ownerId, name: owner.displayName });
      endedOwnerships.push({ unitKey, ownerId: o.ownerId });
      events.push({ ownerKey: `id:${o.ownerId}`, type: "import.ownership_ended", detail: { unit: unitKey } });
    }
    const soldReleased = ended.length > 0 && !!eu?.isSold && !unitSold.some((u) => u.unitKey === unitKey);
    if (soldReleased) unitUnsold.push(unitKey);
    if (ended.length > 0 || (eu && started.length > 0)) ownerChanges.push({ unitKey, ended, started, soldReleased });
  }

  // ---- 10. clients, developments, units, archive, missing
  const newClients: WritePlan["newClients"] = [];
  const newDevelopments: WritePlan["newDevelopments"] = [];
  const newUnits: WritePlan["newUnits"] = [];
  const unarchiveUnits: string[] = [];
  for (const w of active) {
    const ck = w.n.clientKey!;
    if (!clientByKey.has(ck) && !newClients.some((c) => c.clientKey === ck)) newClients.push({ clientKey: ck, name: w.n.clientName });
    const dk = w.n.developmentKey;
    const client = clientByKey.get(ck);
    const knownDev = client && existing.developments.some((d) => d.clientId === client.id && d.nameKey === dk);
    if (!knownDev && !newDevelopments.some((d) => d.clientKey === ck && d.developmentKey === dk)) {
      newDevelopments.push({ clientKey: ck, developmentKey: dk, name: devNames.get(`${ck}|${dk}`)! });
    }
    const eu = existingUnitOf(ck, w.n.unitRef!);
    const uk = unitKeyOf(ck, w.n.unitRef!);
    if (!eu && !newUnits.some((u) => unitKeyOf(u.clientKey, u.unitRef) === uk)) {
      newUnits.push({ clientKey: ck, unitRef: w.n.unitRef!, developmentKey: dk, block: w.n.block === "" ? null : w.n.block });
    }
    if (eu?.archived && !unarchiveUnits.includes(uk)) unarchiveUnits.push(uk);
  }

  const existingUnitsWithKey = existing.units.flatMap((u) => {
    const c = existing.clients.find((x) => x.id === u.clientId);
    return c ? [{ id: u.id, clientKey: c.nameKey, unitRef: u.unitRef, archived: u.archived }] : [];
  });
  const missing = missingUnits(work.map((w) => ({ clientKey: w.n.clientKey, unitRefKey: w.n.unitRef })), existingUnitsWithKey);
  const archiveUnits: string[] = [];
  const missingView: Preview["missingUnits"] = missing.map((unitKey) => {
    const [ck, unit] = unitKey.split("|");
    const eu = existingUnitOf(ck, unit)!;
    const owners = existing.ownerships
      .filter((o) => o.unitId === eu.id)
      .map((o) => existing.owners.find((x) => x.id === o.ownerId)?.displayName ?? "");
    const choice = decisionFor(decisions, "missing_unit", unitKey);
    decisionItems.push({ kind: "missing_unit", subjectKey: unitKey, subject: `${clientNameOf(ck)} / ${unit}`, required: false, choice: choice ?? "keep", inferred: choice === undefined, options: ["archive", "keep"] });
    if (choice === "archive") archiveUnits.push(unitKey);
    return {
      unitKey, unitRef: unit, owners,
      outstandingCents: existing.receivables.filter((r) => r.unitId === eu.id).reduce((s, r) => s + r.amountCents - r.paidCents, 0),
    };
  });

  const seenDemand = new Set(work.flatMap((w) => (w.n.clientKey && w.n.demandRef ? [`${w.n.clientKey}|${w.n.demandRef}`] : [])));
  const presentUnits = new Set(active.map((w) => unitKeyOf(w.n.clientKey!, w.n.unitRef!)));
  const missingReceivables: Preview["missingReceivables"] = [];
  for (const r of existing.receivables) {
    const u = unitById.get(r.unitId);
    const c = u && existing.clients.find((x) => x.id === u.clientId);
    if (!u || !c) continue;
    const uk = unitKeyOf(c.nameKey, u.unitRef);
    if (presentUnits.has(uk) && !seenDemand.has(`${c.nameKey}|${r.demandRef}`)) missingReceivables.push({ unitKey: uk, demandRef: r.demandRef });
  }

  // ---- 11. no usable email
  const noUsableEmail: Preview["noUsableEmail"] = [];
  for (const [key, po] of planOwners) {
    const ps = people.filter((p) => ownerKeyOf(p) === key);
    if (po.existingId !== null) {
      const o = existing.owners.find((x) => x.id === po.existingId)!;
      const status = po.email?.status ?? o.emailStatus;
      if (status !== "valid") noUsableEmail.push({ ownerKey: key, name: o.displayName, reason: status === "invalid" ? "invalid" : "missing", raw: null });
    } else if (po.email?.status !== "valid") {
      const hasContactColumns = ps.some((p) => p.position === 1);
      noUsableEmail.push({
        ownerKey: key, name: po.displayName,
        reason: !hasContactColumns ? "no_contact_columns" : po.email?.status === "invalid" ? "invalid" : "missing",
        raw: po.email?.raw ?? null,
      });
    }
  }

  // ---- 12. merge events and the plan
  for (const m of ownerMerges) {
    events.push({ ownerKey: `id:${m.keepOwnerId}`, type: "import.merged", detail: { absorbed: m.absorbOwnerId } });
  }

  const rows: PreviewRow[] = work.map((w) => {
    const outcome: RowOutcome =
      w.skip.length > 0 ? "skipped"
      : w.duplicateOf !== null ? "deduplicated"
      : !existingReceivable(w.n.clientKey!, w.n.demandRef!) ? "create"
      : rowUpdated.has(w.n.rowNumber) ? "update"
      : "unchanged";
    const parsed = w.n.amountCents !== null && w.n.dueDate !== null && w.n.paidCents !== null;
    return {
      rowNumber: w.n.rowNumber,
      outcome,
      clientKey: w.n.clientKey,
      unitRefKey: w.n.unitRef,
      demandRefKey: w.n.demandRef,
      cleanings: w.cleanings,
      skipReasons: w.skip,
      normalized: parsed
        ? {
            client: w.n.clientName, development: w.n.development, block: w.n.block, unitRef: w.n.unitRef,
            owner1: w.n.owner1Name, owner2: w.n.owner2Name || null, email: w.n.email.value, phone: w.n.phone.value,
            demandRef: w.n.demandRef, demandType: w.n.demandType, period: w.n.period,
            amountCents: w.n.amountCents as Cents, paidCents: w.n.paidCents as Cents, dueDate: w.n.dueDate, notes: w.n.notes,
          }
        : null,
    };
  });
  const counts: Record<RowOutcome, number> = { create: 0, update: 0, unchanged: 0, deduplicated: 0, skipped: 0 };
  for (const r of rows) counts[r.outcome]++;

  const rowOutcomes = rows.map((r) => ({ rowNumber: r.rowNumber, outcome: r.outcome }));

  const plan: WritePlan = {
    newClients,
    newDevelopments,
    newUnits,
    unarchiveUnits: unarchiveUnits.sort(),
    archiveUnits: archiveUnits.sort(),
    owners: [...planOwners.values()].sort((a, b) => (a.ownerKey < b.ownerKey ? -1 : 1)),
    ownerMerges,
    ownerFlags,
    ownerships,
    endedOwnerships,
    unitSold,
    unitUnsold,
    receivables,
    receivableDisputed,
    supersededOverrides: [...supersededOverrides].sort((a, b) => a - b),
    events,
    suggestions: pending.map((d) => ({ nameKey: d.nameKey, anchorA: d.anchorA, anchorB: d.anchorB, evidence: d.evidence })),
    rowOutcomes,
  };

  const preview: Preview = {
    counts,
    newClients: newClients.map((c) => c.name),
    rows,
    changes,
    flags: flagNotices,
    unattributedNotes,
    noUsableEmail,
    decisionsRequired: decisionItems,
    undecided: decisionItems.filter((d) => d.required && d.choice === null).length,
    mergeSuggestions: groupByName(viewPairs),
    blockedMerges,
    ownerChanges,
    missingUnits: missingView,
    missingReceivables,
    unarchive: plan.unarchiveUnits,
  };
  return { preview, plan, fingerprint: fingerprint(plan) };
}
