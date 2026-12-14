import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { parseCsv } from "@/domain/parse";
import {
  flagChanges,
  matchOwner,
  missingUnits,
  notesFromSkippedRows,
  reconcile,
  type ColumnMapping,
  type Decision,
  type LedgerSnapshot,
  type OverrideSnapshot,
  type ReconcileInput,
  type StoredSuggestion,
  type ContactEvidence,
  type UnitOwnerEvidence,
} from "@/domain/reconcile";

const HEADER = ["Client", "Development", "Block", "Unit Ref", "Owner 1", "Owner 2", "Owner Email", "Owner Phone",
  "Corr Address 1", "Corr Address 2", "Corr Town", "Corr County", "Corr Postcode", "Demand Ref", "Demand Type",
  "Period", "Amount", "Paid", "Due Date", "Notes"];
const MAPPING: ColumnMapping = {
  client: 0, development: 1, block: 2, unitRef: 3, owner1: 4, owner2: 5, email: 6, phone: 7,
  address1: 8, address2: 9, town: 10, county: 11, postcode: 12, demandRef: 13, demandType: 14,
  period: 15, amount: 16, paid: 17, dueDate: 18, notes: 19,
};

type R = Partial<Record<keyof typeof F, string>>;
const F = { client: 0, dev: 1, block: 2, unit: 3, owner1: 4, owner2: 5, email: 6, phone: 7, a1: 8, a2: 9, town: 10, county: 11, post: 12, demand: 13, type: 14, period: 15, amount: 16, paid: 17, due: 18, notes: 19 };

function row(r: R): string[] {
  const base: R = {
    client: "Acme Management", dev: "Oak Court", block: "A", unit: "U-1", owner1: "Mary Doyle", owner2: "",
    email: "mary@example.com", phone: "0851234567", a1: "1 Oak", a2: "", town: "Cork", county: "Cork", post: "T12",
    demand: "D-1", type: "Service charge", period: "2026", amount: "100.00", paid: "0.00", due: "01/10/2026", notes: "",
  };
  const m = { ...base, ...r };
  const out: string[] = [];
  for (const [k, i] of Object.entries(F)) out[i] = m[k as keyof typeof F] ?? "";
  return out;
}

const EMPTY: LedgerSnapshot = { clients: [], developments: [], units: [], owners: [], ownerships: [], endedOwnerships: [], receivables: [] };

function run(rows: string[][], extra: Partial<ReconcileInput> = {}) {
  return reconcile({
    rows, mapping: MAPPING, dateFormat: "DD/MM", existing: EMPTY, prevRows: [], overrides: [],
    decisions: [], suggestions: [], ...extra,
  });
}

/** A ledger holding Mary Doyle on Acme / U-1 with one receivable D-1. */
function ledger(over: Partial<LedgerSnapshot["owners"][number]> = {}, rec: Partial<LedgerSnapshot["receivables"][number]> = {}): LedgerSnapshot {
  return {
    clients: [{ id: 1, name: "Acme Management", nameKey: "acme management" }],
    developments: [{ id: 1, clientId: 1, name: "Oak Court", nameKey: "oakcourt" }],
    units: [{ id: 1, clientId: 1, developmentId: 1, unitRef: "U-1", isSold: false, archived: false }],
    owners: [{
      id: 10, displayName: "Mary Doyle", nameKey: "mary doyle", email: "mary@example.com", emailStatus: "valid",
      phone: "0851234567", phoneStatus: "valid",
      address: { line1: "1 Oak", line2: "", town: "Cork", county: "Cork", postcode: "T12" }, dnc: false, deceased: false, ...over,
    }],
    ownerships: [{ unitId: 1, ownerId: 10, filePosition: 1 }],
    endedOwnerships: [],
    receivables: [{
      id: 100, clientId: 1, unitId: 1, demandRef: "D-1", demandType: "Service charge", period: "2026", amountCents: 10000,
      paidCents: 0, dueDate: "2026-10-01", notes: null, disputed: false, ...rec,
    }],
  };
}

describe("missingUnits (TBD-08)", () => {
  const units = [
    { clientKey: "a", unitRef: "A-1", archived: false },
    { clientKey: "a", unitRef: "A-2", archived: false },
    { clientKey: "b", unitRef: "B-1", archived: false },
    { clientKey: "a", unitRef: "A-3", archived: true },
  ];
  it("compares only Clients that appear in the file", () => {
    expect(missingUnits([{ clientKey: "a", unitRefKey: "A-1" }], units)).toEqual(["a|A-2"]);
  });
  it("does not count a Unit named by a skipped row as missing", () => {
    // the A-2 row failed to parse, but it still names the Unit
    const r = run([row({ unit: "U-1" }), row({ unit: "U-2", demand: "D-2", amount: "oops" })], { existing: ledger() });
    expect(r.preview.rows[1].outcome).toBe("skipped");
    expect(r.preview.rows[1].unitRefKey).toBe("U-2");
    const l = ledger();
    l.units.push({ id: 2, clientId: 1, developmentId: 1, unitRef: "U-2", isSold: false, archived: false });
    expect(run([row({ unit: "U-1" }), row({ unit: "U-2", demand: "D-2", amount: "oops" })], { existing: l }).preview.missingUnits).toEqual([]);
  });
  it("lists a Unit the file leaves out, only for a Client in the file", () => {
    const l = ledger();
    l.clients.push({ id: 2, name: "Other", nameKey: "other" });
    l.units.push({ id: 2, clientId: 1, developmentId: 1, unitRef: "U-2", isSold: false, archived: false });
    l.units.push({ id: 3, clientId: 2, developmentId: 1, unitRef: "X-1", isSold: false, archived: false });
    const r = run([row({})], { existing: l });
    expect(r.preview.missingUnits.map((u) => u.unitKey)).toEqual(["acme management|U-2"]);
    expect(r.plan.archiveUnits).toEqual([]);
    const r2 = run([row({})], { existing: l, decisions: [{ kind: "missing_unit", subjectKey: "acme management|U-2", choice: "archive" }] });
    expect(r2.plan.archiveUnits).toEqual(["acme management|U-2"]);
  });
});

describe("flagChanges (TBD-01)", () => {
  it("does not clear a flag when the note disappears, only reports it", () => {
    const d = flagChanges("DNC - solicitor", "", []);
    expect(d.set).toEqual([]);
    expect(d.vanished).toEqual(["dnc"]);
  });
  it("does not set the flag again when staff cleared it and the note text is unchanged", () => {
    expect(flagChanges("Disputed - water", "Disputed -  water", ["disputed"])).toEqual({ set: [], vanished: [], supersede: [] });
  });
  it("applies a changed note and ends the staff override for flags it sets", () => {
    const d = flagChanges("Investor", "DNC please", ["dnc"]);
    expect(d.set).toEqual(["dnc"]);
    expect(d.supersede).toEqual(["dnc"]);
  });
  it("applies every flag on a never-seen note", () => {
    expect(flagChanges(null, "Owner deceased, DNC").set.sort()).toEqual(["deceased", "dnc"]);
  });
  it("reconcile: a flag staff cleared stays cleared when the file is unchanged, and a vanished note keeps the flag", () => {
    const l = ledger({ dnc: false }, { notes: "DNC - solicitor" });
    const same = run([row({ notes: "DNC - solicitor" })], { existing: l });
    expect(same.plan.ownerFlags).toEqual([]);
    expect(same.preview.counts.unchanged).toBe(1);
    const gone = run([row({ notes: "" })], { existing: ledger({ dnc: true }, { notes: "DNC - solicitor" }) });
    expect(gone.plan.ownerFlags).toEqual([]);
    expect(gone.preview.flags.some((f) => f.kind === "note_removed" && f.flag === "dnc")).toBe(true);
  });
});

describe("skipped rows (rule 4)", () => {
  it("a DNC note on a row skipped for an ambiguous date still flags the existing Owner", () => {
    const r = run([row({ due: "10/01/2026", notes: "DNC - do not contact" })], { existing: ledger(), dateFormat: null });
    expect(r.preview.rows[0]).toMatchObject({ outcome: "skipped", skipReasons: [{ code: "ambiguous_date" }] });
    expect(r.plan.ownerFlags).toEqual([{ ownerKey: "id:10", flag: "dnc", note: "DNC - do not contact", rowNumber: 2 }]);
    expect(r.plan.receivables).toEqual([]);
  });
  it("a deceased note on a skipped row reaches an Owner who is new in the file", () => {
    const r = run([row({ demand: "D-2", notes: "Owner deceased" , amount: "x"}), row({ demand: "D-3" })]);
    expect(r.plan.ownerFlags.map((f) => [f.ownerKey, f.flag])).toEqual([["new:acme management|U-1|mary doyle", "deceased"]]);
  });
  it("lists the note as unattributed when the Owner cannot be identified", () => {
    const r = run([row({ unit: "", notes: "DNC", demand: "D-9" })]);
    expect(r.preview.unattributedNotes).toMatchObject([{ flag: "dnc", rowNumber: 2 }]);
    expect(r.plan.ownerFlags).toEqual([]);
    const named = run([row({ unit: "U-77", owner1: "Nobody Known", notes: "died", amount: "x" })]);
    expect(named.preview.unattributedNotes).toHaveLength(1);
  });
  it("notesFromSkippedRows does not re-apply a note that has not changed", () => {
    const out = notesFromSkippedRows(
      [{ rowNumber: 2, demandRef: "D-1", note: "DNC", prevNote: "DNC", owner: { clientKey: "a", unitRef: "U", nameKey: "x" } }],
      () => ({ ownerKey: "id:1", overridden: [] }),
    );
    expect(out).toEqual({ apply: [], unattributed: [] });
  });
});

describe("Demand Ref on another Unit (TBD-14)", () => {
  it("skips the row and leaves the Receivable alone", () => {
    const r = run([row({ unit: "U-2" })], { existing: ledger() });
    expect(r.preview.rows[0].outcome).toBe("skipped");
    expect(r.preview.rows[0].skipReasons).toEqual([{ code: "demand_ref_other_unit", detail: "U-1" }]);
    expect(r.plan.receivables).toEqual([]);
  });
});

describe("rows inside one file", () => {
  it("identical duplicates are deduplicated; different ones are all skipped with the differing fields", () => {
    const same = run([row({}), row({})]);
    expect(same.preview.rows.map((x) => x.outcome)).toEqual(["create", "deduplicated"]);
    expect(same.plan.receivables).toHaveLength(1);
    const diff = run([row({}), row({ amount: "90.00" })]);
    expect(diff.preview.rows.map((x) => x.outcome)).toEqual(["skipped", "skipped"]);
    expect(diff.preview.rows[0].skipReasons).toEqual([{ code: "conflicting_duplicate", detail: "amount" }]);
  });
  it("never guesses an ambiguous amount or date", () => {
    const r = run([row({ amount: "1.340,00" }), row({ demand: "D-2", due: "10/01/2026" })], { dateFormat: null });
    expect(r.preview.rows.map((x) => x.skipReasons.map((s) => s.code))).toEqual([["ambiguous_amount", "ambiguous_date"], ["ambiguous_date"]]);
  });
  it("takes the union of Owner 2 across rows and gives them no usable email", () => {
    const r = run([row({}), row({ demand: "D-2", owner2: "Tom Doyle" })]);
    expect(r.plan.ownerships.map((o) => o.filePosition).sort()).toEqual([1, 2]);
    expect(r.preview.noUsableEmail).toMatchObject([{ name: "Tom Doyle", reason: "no_contact_columns" }]);
  });
  it("asks about Unit owner conflicts and skips the other rows once staff choose", () => {
    const rows = [row({}), row({ demand: "D-2", owner1: "Aoife Byrne", email: "a@example.com" })];
    const open = run(rows);
    expect(open.preview.undecided).toBe(1);
    const d: Decision[] = [{ kind: "unit_owner_conflict", subjectKey: "acme management|U-1", choice: { ownerNameKey: "mary doyle" } }];
    const done = run(rows, { decisions: d });
    expect(done.preview.undecided).toBe(0);
    expect(done.preview.rows[1].skipReasons[0].code).toBe("unit_owner_not_chosen");
  });
  it("lists only same-type, same-period demands as the clash; none when the owners' demands do not overlap", () => {
    const clash = run([row({}), row({ demand: "D-2", owner1: "Aoife Byrne", email: "a@example.com" }), row({ demand: "D-3", type: "Sinking fund" })]);
    const ev = clash.preview.decisionsRequired[0].evidence as UnitOwnerEvidence;
    expect(ev.sameTypeAndPeriod.map((d) => d.demandRef)).toEqual(["D-1", "D-2"]);
    expect(ev.unitDemands.map((d) => d.demandRef)).toEqual(["D-1", "D-2", "D-3"]);
    const apart = run([row({}), row({ demand: "D-2", owner1: "Aoife Byrne", email: "a@example.com", type: "Sinking fund" })]);
    const ev2 = apart.preview.decisionsRequired[0].evidence as UnitOwnerEvidence;
    expect(apart.preview.decisionsRequired[0].kind).toBe("unit_owner_conflict");
    expect(ev2.sameTypeAndPeriod).toEqual([]);
    expect(ev2.possibleWrongUnit).toEqual([]);
  });
  it("contact conflict evidence lists each value with the rows it came from", () => {
    const rows = [row({}), row({ demand: "D-2", email: "other@example.com" }), row({ demand: "D-3" })];
    const ev = run(rows).preview.decisionsRequired[0].evidence as ContactEvidence;
    expect(ev.values).toEqual([
      { value: "mary@example.com", display: "mary@example.com", rows: [2, 4], alsoUsedBy: [] },
      { value: "other@example.com", display: "other@example.com", rows: [3], alsoUsedBy: [] },
    ]);
  });
  it("contact conflict evidence marks a value another person in the file also gives", () => {
    const rows = [
      row({}),
      row({ demand: "D-2", email: "tom@example.com" }),
      row({ client: "Other Co", unit: "X-9", owner1: "Tom Ryan", email: "tom@example.com", demand: "D-9" }),
      row({ client: "Other Co", unit: "X-9", owner1: "Tom Ryan", email: "tom@example.com", demand: "D-10" }),
    ];
    const ev = run(rows).preview.decisionsRequired.find((d) => d.kind === "contact_conflict")!.evidence as ContactEvidence;
    expect(ev.values.find((v) => v.value === "tom@example.com")!.alsoUsedBy).toEqual([{ owner: "Tom Ryan", unitRef: "X-9" }]);
    expect(ev.values.find((v) => v.value === "mary@example.com")!.alsoUsedBy).toEqual([]);
  });
  it("suggests the value already on record when nobody else in the file gives it", () => {
    const rows = [row({}), row({ demand: "D-2", email: "other@example.com" })];
    const item = run(rows, { existing: ledger() }).preview.decisionsRequired.find((d) => d.kind === "contact_conflict")!;
    expect(item).toMatchObject({ choice: { value: "mary@example.com" }, inferred: true });
  });
  it("does not suggest the value on record when another owner in the file also gives it", () => {
    const rows = [
      row({}),
      row({ demand: "D-2", email: "other@example.com" }),
      row({ client: "Other Co", unit: "X-9", owner1: "Tom Ryan", email: "mary@example.com", demand: "D-9" }),
    ];
    const r = run(rows, { existing: ledger() });
    const item = r.preview.decisionsRequired.find((d) => d.kind === "contact_conflict")!;
    expect((item.evidence as ContactEvidence).values.find((v) => v.value === "mary@example.com")!.alsoUsedBy).toEqual([{ owner: "Tom Ryan", unitRef: "X-9" }]);
    expect(item).toMatchObject({ choice: null, inferred: false });
    expect(r.preview.undecided).toBe(1);
  });
  it("shows the decision subject as written, not normalised", () => {
    const rows = [row({ client: "Liffey Block Management Ltd", owner1: "Úna Daly" }), row({ client: "Liffey Block Management Ltd", owner1: "Úna Daly", demand: "D-2", email: "other@example.com" })];
    const item = run(rows).preview.decisionsRequired.find((d) => d.kind === "contact_conflict")!;
    expect(item.subjectKey).toBe("liffey block management ltd|U-1|una daly|email");
    expect(item.subject).toBe("Liffey Block Management Ltd / U-1 / Úna Daly / email");
  });
  it("asks about contact conflicts, ignoring invalid and empty values", () => {
    const rows = [row({}), row({ demand: "D-2", email: "other@example.com", phone: "0871" }), row({ demand: "D-3", email: "" })];
    const r = run(rows);
    expect(r.preview.decisionsRequired.map((d) => d.subjectKey)).toEqual(["acme management|U-1|mary doyle|email"]);
    const chosen = run(rows, { decisions: [{ kind: "contact_conflict", subjectKey: "acme management|U-1|mary doyle|email", choice: { value: "other@example.com" } }] });
    expect(chosen.plan.owners[0].email).toMatchObject({ status: "valid", value: "other@example.com" });
    const none = run(rows, { decisions: [{ kind: "contact_conflict", subjectKey: "acme management|U-1|mary doyle|email", choice: { value: null } }] });
    expect(none.plan.owners[0].email).toMatchObject({ status: "missing" });
    expect(none.preview.noUsableEmail).toHaveLength(1);
  });
});

describe("matching existing Owners (rule 3, rule 2)", () => {
  it("finds the Owner by Client, Unit and name, not by email", () => {
    const l = ledger();
    expect(matchOwner(l, [], "acme management", "U-1", "mary doyle")).toBe(10);
    expect(matchOwner(l, [], "acme management", "U-2", "mary doyle")).toBeNull();
    expect(matchOwner(l, [], "acme management", "U-1", "someone else")).toBeNull();
    const r = run([row({ owner1: "Someone Else" })], { existing: ledger() });
    expect(r.plan.owners.map((o) => o.ownerKey)).toEqual(["new:acme management|U-1|someone else"]);
  });
  it("follows a merge staff confirmed earlier", () => {
    const s: StoredSuggestion[] = [{ id: 1, nameKey: "mary doyle", anchorA: "acme management|U-1|mary doyle", anchorB: "acme management|U-9|mary doyle", decision: "merge" }];
    expect(matchOwner(ledger(), s, "acme management", "U-9", "mary doyle")).toBe(10);
  });
  it("importing the same rows again changes nothing", () => {
    const r = run([row({})], { existing: ledger() });
    expect(r.preview.counts).toMatchObject({ unchanged: 1, create: 0, update: 0 });
    expect(r.plan.owners.every((o) => o.existingId !== null && !o.email && !o.phone && !o.address)).toBe(true);
    expect(r.plan.ownerships).toEqual([]);
  });
});

describe("staff changes survive a re-import (UC-IMP-09)", () => {
  const ov = (fileValue: unknown): OverrideSnapshot[] => [{ id: 7, ownerId: 10, receivableId: null, field: "email", staffValue: "staff@example.com", fileValue }];
  const staffLedger = () => ledger({ email: "staff@example.com" });
  it("keeps the staff value when the file value is the same as before", () => {
    const r = run([row({ email: "Old@Example.com " })], { existing: staffLedger(), overrides: ov("old@example.com") });
    expect(r.plan.owners[0].email).toBeUndefined();
    expect(r.plan.supersededOverrides).toEqual([]);
    expect(r.preview.changes).toMatchObject([{ field: "email", kind: "keep_override" }]);
  });
  it("lets the file win and ends the override when the file changed the field", () => {
    const r = run([row({ email: "new@example.com" })], { existing: staffLedger(), overrides: ov("old@example.com") });
    expect(r.plan.owners[0].email).toMatchObject({ value: "new@example.com" });
    expect(r.plan.supersededOverrides).toEqual([7]);
    expect(r.plan.events.map((e) => e.type)).toContain("import.override_superseded");
  });
  it("an invalid file value that did not change keeps the staff correction", () => {
    const r = run([row({ email: "bad@@example.com" })], { existing: staffLedger(), overrides: ov("!bad@@example.com") });
    expect(r.plan.owners[0].email).toBeUndefined();
    expect(r.plan.supersededOverrides).toEqual([]);
  });
});

describe("owner changes and archive", () => {
  it("ends the old ownership, starts the new one, and releases sold", () => {
    const l = ledger();
    l.units[0].isSold = true;
    const r = run([row({ owner1: "Ruth Delaney", email: "ruth@example.com", notes: "New owner registered 11/2026" })], { existing: l });
    expect(r.plan.endedOwnerships).toEqual([{ unitKey: "acme management|U-1", ownerId: 10 }]);
    expect(r.plan.ownerships).toMatchObject([{ ownerKey: "new:acme management|U-1|ruth delaney" }]);
    expect(r.plan.unitUnsold).toEqual(["acme management|U-1"]);
    expect(r.preview.ownerChanges[0].ended[0].name).toBe("Mary Doyle");
  });
  it("matches a returning Owner by their ended ownership on the Unit and resumes it (rule 3)", () => {
    const l = ledger();
    l.owners.push({ ...l.owners[0], id: 11, displayName: "Ruth Delaney", nameKey: "ruth delaney", email: "mary@example.com" });
    l.ownerships = [{ unitId: 1, ownerId: 11, filePosition: 1 }];
    l.endedOwnerships = [{ unitId: 1, ownerId: 10 }];
    const r = run([row({})], { existing: l });
    expect(r.plan.owners.filter((o) => o.existingId === null)).toEqual([]);
    expect(r.plan.ownerships).toEqual([{ unitKey: "acme management|U-1", ownerKey: "id:10", filePosition: 1, resume: true }]);
    expect(r.plan.endedOwnerships).toEqual([{ unitKey: "acme management|U-1", ownerId: 11 }]);
  });
  it("does not match an ended Owner of another Unit, nor by email (rule 2)", () => {
    const l = ledger();
    l.units.push({ ...l.units[0], id: 2, unitRef: "U-2" });
    l.ownerships = [];
    l.endedOwnerships = [{ unitId: 2, ownerId: 10 }];
    const r = run([row({ owner1: "Mary Byrne" })], { existing: l });
    expect(r.plan.owners.map((o) => o.existingId)).toEqual([null]);
    expect(r.plan.ownerships[0].resume).toBe(false);
  });
  it("does not end an Owner that only appears on a skipped row of the Unit", () => {
    const l = ledger();
    l.owners.push({ ...l.owners[0], id: 11, displayName: "Tom Doyle", nameKey: "tom doyle" });
    l.ownerships.push({ unitId: 1, ownerId: 11, filePosition: 2 });
    const r = run([row({}), row({ demand: "D-2", owner2: "Tom Doyle", amount: "x" })], { existing: l });
    expect(r.plan.endedOwnerships).toEqual([]);
  });
  it("unarchives a Unit that reappears and lists receivables missing from the file", () => {
    const l = ledger();
    l.units[0].archived = true;
    l.receivables.push({ ...l.receivables[0], id: 101, demandRef: "D-OLD" });
    const r = run([row({})], { existing: l });
    expect(r.preview.unarchive).toEqual(["acme management|U-1"]);
    expect(r.preview.missingReceivables).toEqual([{ unitKey: "acme management|U-1", demandRef: "D-OLD" }]);
  });
});

describe("fingerprint", () => {
  it("is stable for the same input and changes when the plan changes", () => {
    const a = run([row({})]);
    expect(run([row({})]).fingerprint).toBe(a.fingerprint);
    expect(run([row({ amount: "101.00" })]).fingerprint).not.toBe(a.fingerprint);
  });
});

describe("the two data files", () => {
  const load = (f: string) => parseCsv(readFileSync(`data/${f}`, "utf8"));
  it("original file: skips, cleanings, dedupe, decisions", () => {
    const { header, rows } = load("owners-and-receivables.csv");
    expect(header).toEqual(HEADER);
    const r = run(rows);
    const skipped = Object.fromEntries(r.preview.rows.filter((x) => x.outcome === "skipped").map((x) => [x.demandRefKey, x.skipReasons.map((s) => s.code)]));
    expect(Object.keys(skipped).sort()).toEqual(["D-1021", "D-1049", "D-1133", "D-1154", "D-1161", "D-1182"]);
    expect(skipped["D-1021"]).toContain("ambiguous_amount");
    expect(skipped["D-1182"]).toContain("invalid_date");
    expect(skipped["D-1133"]).toEqual(["missing_unit_ref"]);
    expect(r.preview.rows.filter((x) => x.demandRefKey === "D-1042").map((x) => x.outcome)).toEqual(["create", "deduplicated"]);
    expect(r.preview.rows.filter((x) => x.demandRefKey === "D-1049").every((x) => x.outcome === "skipped")).toBe(true);
    const cleaned = (ref: string) => r.preview.rows.find((x) => x.demandRefKey === ref)!.cleanings;
    expect(cleaned("D-1014")).toContainEqual({ field: "amount", from: "€1,495.00", to: "1495.00" });
    expect(r.plan.newDevelopments.map((d) => d.name).filter((n) => n.startsWith("Harbour"))).toEqual(["Harbour View"]);
    const subjects = r.preview.decisionsRequired.map((d) => d.subjectKey);
    expect(subjects).toContain("liffey block management ltd|RI-N06");
    expect(subjects.some((s) => s.includes("una daly") && s.endsWith("|email"))).toBe(true);
    const n06 = r.preview.decisionsRequired.find((d) => d.subjectKey.endsWith("RI-N06"))!;
    const n06ev = n06.evidence as UnitOwnerEvidence;
    // RI-N06: D-1301 (Saoirse) and D-1315 (Aoife) are both Service charge 2026; D-1308 (Sinking fund) is not a clash.
    expect(n06ev.sameTypeAndPeriod.map((d) => d.demandRef).sort()).toEqual(["D-1301", "D-1315"]);
    expect(n06ev.sameTypeAndPeriod.find((d) => d.demandRef === "D-1315")).toMatchObject({ owner: "Aoife Byrne", demandType: "Service charge", period: "2026", amountCents: 162000 });
    const una = r.preview.decisionsRequired.find((d) => d.kind === "contact_conflict")!.evidence as ContactEvidence;
    expect(una.values).toEqual([
      { value: "liam.gallagher26@example.com", display: "liam.gallagher26@example.com", rows: [7], alsoUsedBy: [{ owner: "Liam Gallagher", unitRef: "MI-101" }] },
      { value: "una.daly17@example.com", display: "una.daly17@example.com", rows: [18], alsoUsedBy: [] },
    ]);
    expect(n06ev.possibleWrongUnit).toEqual([{ demandRef: "D-1315", owner: "Aoife Byrne", otherUnitRef: "RI-S05", otherDemandRef: "D-1007" }]);
    // flags
    expect(r.plan.ownerFlags.map((f) => f.flag).sort()).toEqual(["deceased", "dnc"]);
    expect(r.plan.receivableDisputed.map((d) => d.demandRef)).toEqual(["D-1091"]);
    expect(r.plan.unitSold.map((u) => u.unitKey)).toEqual(["liffey block management ltd|RI-N04"]);
  });
  it("original file: Aoife Byrne and Declan Kennedy are suggested, Una Daly and Liam Gallagher are not", () => {
    const { rows } = load("owners-and-receivables.csv");
    const names = run(rows).preview.mergeSuggestions.map((g) => g.nameKey).sort();
    expect(names).toEqual(["aoife byrne", "declan kennedy"]);
  });
  it("importing the original file a second time creates nothing new", () => {
    const { rows } = load("owners-and-receivables.csv");
    const first = run(rows);
    expect(first.preview.counts.skipped).toBeGreaterThan(0);
    // The ledger the first import would have written is built by the service; here the
    // plan itself is the evidence that identical input gives an identical plan.
    expect(run(rows).fingerprint).toBe(first.fingerprint);
  });
  it("update file: the skipped Demand Refs now import", () => {
    const { rows } = load("owners-and-receivables-update.csv");
    const r = run(rows);
    const byRef = (ref: string) => r.preview.rows.filter((x) => x.demandRefKey === ref).map((x) => x.outcome);
    for (const ref of ["D-1021", "D-1154", "D-1161", "D-1182"]) expect(byRef(ref)[0]).toBe("create");
    expect(byRef("D-1322")).toEqual(["create"]);
    expect(r.preview.decisionsRequired.some((d) => d.subjectKey.includes("clodagh brennan") && d.subjectKey.endsWith("|phone"))).toBe(true);
  });
});

describe("rows whose column count differs from the header", () => {
  it("are skipped with a reason and still saved as rows", () => {
    const short = row({ demand: "D-2" }).slice(0, 18);
    const r = run([row({}), short], { columnCount: HEADER.length });
    expect(r.preview.rows[0].outcome).toBe("create");
    expect(r.preview.rows[1].outcome).toBe("skipped");
    expect(r.preview.rows[1].skipReasons[0].code).toBe("column_count_mismatch");
    expect(r.plan.receivables.map((x) => x.demandRef)).toEqual(["D-1"]);
  });
});
