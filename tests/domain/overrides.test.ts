import { describe, expect, it } from "vitest";

import { applyStaffEdit, contactKey, parseContactInput, shouldFileOverride } from "@/domain/overrides";

describe("shouldFileOverride", () => {
  it("is true only when the file now says something different from what it said at the staff edit", () => {
    expect(shouldFileOverride("a@x.ie", "a@x.ie")).toBe(false);
    expect(shouldFileOverride("a@x.ie", "b@x.ie")).toBe(true);
    expect(shouldFileOverride(null, null)).toBe(false);
    expect(shouldFileOverride(undefined, null)).toBe(false);
    // TBD-13: Owner 2 has no contact in the file; the file never speaks, so it never overrides
    expect(shouldFileOverride(null, null)).toBe(false);
  });
  it("compares structured values by content", () => {
    expect(shouldFileOverride({ a: 1, b: [2] }, { b: [2], a: 1 })).toBe(false);
    expect(shouldFileOverride(["x", "y"], ["x", "z"])).toBe(true);
  });
});

describe("applyStaffEdit", () => {
  it("the first edit records what the file gave, null when it gave nothing", () => {
    expect(applyStaffEdit(null, "old@x.ie")).toEqual({ fileValue: "old@x.ie" });
    expect(applyStaffEdit(null, null)).toEqual({ fileValue: null });
  });
  it("a later edit keeps the file value already on record", () => {
    expect(applyStaffEdit({ fileValue: "file@x.ie" }, "first-edit@x.ie")).toEqual({ fileValue: "file@x.ie" });
    expect(applyStaffEdit({ fileValue: null }, "first-edit@x.ie")).toEqual({ fileValue: null });
  });
});

describe("parseContactInput", () => {
  it("refuses an invalid email and normalises a valid one", () => {
    expect(parseContactInput("email", "not-an-email")).toMatchObject({ ok: false, code: "invalid_email" });
    expect(parseContactInput("email", " Mary.Doyle@Example.IE ")).toMatchObject({ ok: true, write: { status: "valid", value: "mary.doyle@example.ie" } });
  });
  it("keeps a phone that looks wrong as invalid, and blank clears", () => {
    expect(parseContactInput("phone", "call me")).toMatchObject({ ok: true, write: { status: "invalid", value: null, raw: "call me" } });
    expect(parseContactInput("phone", "")).toMatchObject({ ok: true, write: { status: "missing", raw: null } });
  });
  it("takes an address as separate lines", () => {
    const a = { line1: "1 Quay", line2: "", town: "Cork", county: "Cork", postcode: "T12" };
    expect(parseContactInput("address", a)).toMatchObject({ ok: true, write: { status: "valid", address: a } });
    expect(parseContactInput("address", "1 Quay, Cork")).toMatchObject({ ok: false });
  });
});

describe("contactKey", () => {
  const base = { email: null, emailRaw: null, emailStatus: "missing", phone: null, phoneRaw: null, phoneStatus: "missing", address: null };
  it("uses the same forms the import compares", () => {
    expect(contactKey("email", { ...base, email: "a@x.ie", emailRaw: "A@x.ie", emailStatus: "valid" })).toBe("a@x.ie");
    expect(contactKey("email", { ...base, emailRaw: "a @x", emailStatus: "invalid" })).toBe("!a@x");
    expect(contactKey("phone", base)).toBeNull();
    expect(contactKey("address", { ...base, address: { line1: "1 Quay", line2: "", town: "Cork", county: "", postcode: "" } })).toBe("1 quay |  | cork |  | ");
  });
});
