import { describe, expect, it } from "vitest";

import { centsFromDb } from "@/domain/money";

describe("centsFromDb", () => {
  it("reads bigint text, including negatives", () => {
    expect(centsFromDb("149500")).toBe(149500);
    expect(centsFromDb("-12500")).toBe(-12500);
  });
  it("refuses text that is not a safe integer", () => {
    expect(() => centsFromDb("12.5")).toThrow();
    expect(() => centsFromDb("99999999999999999999")).toThrow();
  });
});
