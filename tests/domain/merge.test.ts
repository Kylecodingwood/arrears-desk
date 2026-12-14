import { describe, expect, it } from "vitest";

import {
  anchorOf,
  groupByName,
  mergeBlockers,
  suggestMerges,
  type MergePerson,
  type MergeSnapshot,
} from "@/domain/merge";
import { clientKey, personNameKey } from "@/domain/normalize";

function person(name: string, unit: string, extra: Partial<MergePerson> = {}): MergePerson {
  const nameKey = personNameKey(name);
  return {
    anchor: anchorOf(clientKey("Harbour Property"), unit, nameKey), nameKey, name, clientName: "Harbour Property",
    unitRef: unit, ownerId: null, inFile: true, email: null, phone: null, address: null, ...extra,
  };
}

describe("suggestMerges", () => {
  it("does not suggest a merge for two different people who share an email (rule 2)", () => {
    const shared = "liam.gallagher26@example.com";
    const out = suggestMerges([
      person("Úna Daly", "RI-N05", { email: shared }),
      person("Liam Gallagher", "MI-101", { email: shared }),
    ]);
    expect(out).toEqual([]);
  });

  it("suggests the same name on different Units, with email only as evidence", () => {
    const out = suggestMerges([
      person("Aoife Byrne", "RI-S05", { email: "aoife@example.com", phone: "087 1" }),
      person("AOIFE  BYRNE", "RI-N06", { email: "aoife@example.com", phone: "087 1" }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].evidence).toEqual({ email: "same", phone: "same", address: "unknown" });
    expect(out[0].anchorA < out[0].anchorB).toBe(true);
  });

  it("reports contact details that are not comparable as unknown", () => {
    const [d] = suggestMerges([person("Declan Kennedy", "MI-106", { email: "d@example.com" }), person("Declan Kennedy", "RI-S04")]);
    expect(d.evidence.email).toBe("unknown");
  });

  it("treats the same name on one Unit as one person", () => {
    expect(suggestMerges([person("Tom Doyle", "U-1"), person("Tom Doyle", "U-1")])).toEqual([]);
    expect(suggestMerges([person("Tom Doyle", "U-1")])).toEqual([]);
  });

  it("is the same pair once, whatever the input order", () => {
    const a = person("Aoife Byrne", "A");
    const b = person("Aoife Byrne", "B");
    expect(suggestMerges([a, b])).toEqual(suggestMerges([b, a, a]));
    expect(suggestMerges([a, b, a])).toHaveLength(1);
  });

  it("does not ask about two Units that already belong to one existing Owner, or two Owners not in the file", () => {
    expect(suggestMerges([person("Ann", "A", { ownerId: 5 }), person("Ann", "B", { ownerId: 5 })])).toEqual([]);
    expect(suggestMerges([person("Ann", "A", { ownerId: 5, inFile: false }), person("Ann", "B", { ownerId: 6, inFile: false })])).toEqual([]);
    expect(suggestMerges([person("Ann", "A", { ownerId: 5, inFile: false }), person("Ann", "B")])).toHaveLength(1);
  });

  it("puts one person on three Units into a single group", () => {
    const drafts = suggestMerges([person("Aoife Byrne", "A"), person("Aoife Byrne", "B"), person("Aoife Byrne", "C"), person("Ciara Ryan", "A"), person("Ciara Ryan", "B")]);
    expect(drafts).toHaveLength(4); // 3 pairs + 1 pair
    const groups = groupByName(drafts);
    expect(groups.map((g) => [g.nameKey, g.anchors.length, g.suggestions.length])).toEqual([
      ["aoife byrne", 3, 3],
      ["ciara ryan", 2, 1],
    ]);
  });
});

describe("mergeBlockers", () => {
  const snap: MergeSnapshot = {
    history: {
      1: { messages: false, commitments: false, enrollments: false, quotas: false },
      2: { messages: true, commitments: false, enrollments: true, quotas: false },
    },
    currentUnitIds: { 1: [10], 2: [11], 3: [10] },
  };
  it("blocks absorbing an Owner who has messages, commitments, enrollments or quota rows", () => {
    expect(mergeBlockers({ ownerId: 1 }, { ownerId: 2 }, snap)).toEqual([{ code: "has_history", sources: ["messages", "enrollments"] }]);
  });
  it("allows a clean Owner to be absorbed, and anyone to be kept", () => {
    expect(mergeBlockers({ ownerId: 2 }, { ownerId: 1 }, snap)).toEqual([]);
  });
  it("blocks two Owners who both currently own the same Unit", () => {
    expect(mergeBlockers({ ownerId: 1 }, { ownerId: 3 }, snap)).toEqual([{ code: "same_unit", unitIds: [10] }]);
  });
  it("never blocks someone who is new in this batch", () => {
    expect(mergeBlockers({ ownerId: 2 }, { ownerId: null }, snap)).toEqual([]);
    expect(mergeBlockers({ ownerId: null }, { ownerId: 2 }, snap)).toEqual([]);
  });
});
