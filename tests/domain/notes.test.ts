import { describe, expect, it } from "vitest";

import { parseNote } from "@/domain/notes";

describe("parseNote", () => {
  it("recognises do not contact", () => {
    const t = "DNC - solicitor acting, do not contact owner directly";
    expect(parseNote(t)).toEqual({ raw: t, dnc: true });
    expect(parseNote("please do not contact").dnc).toBe(true);
  });
  it("recognises disputes", () => {
    const t = "Disputed - water ingress in bathroom, awaiting engineer";
    expect(parseNote(t)).toEqual({ raw: t, disputed: true });
  });
  it("recognises a deceased owner", () => {
    const t = "Owner deceased - correspond with estate (executor: see file)";
    expect(parseNote(t)).toEqual({ raw: t, deceased: true });
    expect(parseNote("Owner died in May").deceased).toBe(true);
  });
  it("recognises a sold unit, and does not mistake the new-owner note for it", () => {
    const sold = "Owner sold unit 03/2026 - new owner not yet registered";
    expect(parseNote(sold)).toEqual({ raw: sold, sold: true });
    const fresh = "New owner registered 11/2026";
    expect(parseNote(fresh)).toEqual({ raw: fresh, newOwner: true });
  });
  it("applies several flags from one note", () => {
    expect(parseNote("DNC and disputed")).toMatchObject({ dnc: true, disputed: true });
  });
  it("keeps unrecognised notes as plain text", () => {
    for (const t of ["Investor - owns two units", "Refund of 2025 overcharge", "Arrears carried forward from 2025", ""]) {
      expect(parseNote(t)).toEqual({ raw: t });
    }
  });
});
