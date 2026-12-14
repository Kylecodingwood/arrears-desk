import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { alsoUsedByText, choicesFor, possibleWrongUnitText } from "@/app/import/[batchId]/preview/decision-text";
import { parseCsv } from "@/domain/parse";
import { reconcile, type ColumnMapping, type ContactEvidence, type UnitOwnerEvidence } from "@/domain/reconcile";

const MAPPING: ColumnMapping = {
  client: 0, development: 1, block: 2, unitRef: 3, owner1: 4, owner2: 5, email: 6, phone: 7,
  address1: 8, address2: 9, town: 10, county: 11, postcode: 12, demandRef: 13, demandType: 14,
  period: 15, amount: 16, paid: 17, dueDate: 18, notes: 19,
};

const preview = reconcile({
  rows: parseCsv(readFileSync("data/owners-and-receivables.csv", "utf8")).rows,
  mapping: MAPPING, dateFormat: "DD/MM", prevRows: [], overrides: [], decisions: [], suggestions: [],
  existing: { clients: [], developments: [], units: [], owners: [], ownerships: [], endedOwnerships: [], receivables: [] },
}).preview;
const n06 = preview.decisionsRequired.find((d) => d.kind === "unit_owner_conflict" && d.subjectKey.endsWith("|RI-N06"))!;
const contact = preview.decisionsRequired.find((d) => d.kind === "contact_conflict")!;

describe("decision wording (RI-N06 and Una Daly from the original file)", () => {
  it("says which demands each owner choice skips, and why", () => {
    const c = choicesFor(n06);
    const saoirse = c.find((x) => x.label === "Owner is Saoirse Sheridan")!;
    expect(saoirse.effect).toMatch(/; D-1301, D-1308 are kept\. D-1315 will be skipped, reason unit_owner_not_chosen\.$/);
    const aoife = c.find((x) => x.label === "Owner is Aoife Byrne")!;
    expect(aoife.effect).toContain("D-1315 is kept. D-1301, D-1308 will be skipped, reason unit_owner_not_chosen.");
    expect(c.at(-1)!.effect).toContain("will be skipped, reason unit_owner_conflict_skipped");
    expect(c.map((x) => x.value)).toEqual([...n06.options.map((o) => ({ ownerNameKey: (o as { ownerNameKey: string }).ownerNameKey })), { skip: true }]);
  });

  it("explains a possible wrong Unit Ref in one sentence", () => {
    const [w] = (n06.evidence as UnitOwnerEvidence).possibleWrongUnit;
    expect(possibleWrongUnitText(w)).toBe(
      "D-1315 (Aoife Byrne) has the same type, period and amount as Aoife Byrne's D-1007 on RI-S05, so its Unit Ref may have been entered wrong.",
    );
  });

  it("offers each contact value, plus none, with what saving does", () => {
    const c = choicesFor(contact);
    expect(c.map((x) => x.value)).toEqual([...contact.options, { value: null }]);
    expect(c[0].effect).toMatch(/^Úna Daly's email is saved as /);
    expect(c.at(-1)!.label).toBe("Use none");
  });

  it("warns when a candidate email is also another owner's", () => {
    const [liam] = (contact.evidence as ContactEvidence).values;
    expect(alsoUsedByText("email", liam.alsoUsedBy)).toBe("This email is also Liam Gallagher's (MI-101).");
    expect(alsoUsedByText("phone", [{ owner: "A", unitRef: "U-1" }, { owner: "B", unitRef: "U-2" }])).toBe("This phone is also A's (U-1) and B's (U-2).");
  });
});
