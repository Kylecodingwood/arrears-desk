import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { inferDateFormat, parseAmount, parseCsv, parseDate } from "@/domain/parse";

const cents = (t: string) => {
  const r = parseAmount(t);
  return r.ok ? r.cents : r.reason;
};
const date = (t: string, f: "DD/MM" | "MM/DD" | null = "DD/MM") => {
  const r = parseDate(t, f);
  return r.ok ? r.date : r.reason;
};

describe("parseAmount", () => {
  it.each([
    ["1150.00", 115000],
    ["1280.75", 128075],
    ["1875.5", 187550],
    ["0.00", 0],
    ["€1,495.00", 149500],
    ["-120.00", -12000],
    ["1,340.00", 134000],
    [" 85 ", 8500],
  ])("reads %s", (text, expected) => expect(cents(text)).toBe(expected));

  it("refuses 1.340,00 instead of guessing", () => {
    expect(cents("1.340,00")).toBe("ambiguous_amount");
    expect(cents("1.340")).toBe("ambiguous_amount");
    expect(cents("1,34")).toBe("ambiguous_amount");
  });
  it("rejects empty, words and too many decimals", () => {
    expect(cents("")).toBe("empty_amount");
    expect(cents("one thousand")).toBe("invalid_amount");
    expect(cents("12.3456")).toBe("invalid_amount");
  });
});

describe("parseDate", () => {
  it("reads every spelling in the files", () => {
    expect(date("01/10/2026")).toBe("2026-10-01");
    expect(date("31/10/2026")).toBe("2026-10-31");
    expect(date("2026-10-01")).toBe("2026-10-01");
    expect(date("1 Oct 2026")).toBe("2026-10-01");
  });
  it("uses the confirmed format", () => {
    expect(date("10/01/2026", "DD/MM")).toBe("2026-01-10");
    expect(date("10/01/2026", "MM/DD")).toBe("2026-10-01");
  });
  it("skips 10/01/2026 when the format is not confirmed", () => {
    expect(date("10/01/2026", null)).toBe("ambiguous_date");
  });
  it("rejects dates that do not exist or cannot be read", () => {
    expect(date("31/09/2026")).toBe("invalid_date");
    expect(date("29/02/2026")).toBe("invalid_date");
    expect(date("")).toBe("empty_date");
    expect(date("next week")).toBe("unparseable_date");
  });
});

describe("inferDateFormat", () => {
  it("proposes DD/MM when a first part is above 12", () => {
    const r = inferDateFormat(["01/10/2026", "31/10/2026", "2026-10-01"]);
    expect(r.candidates).toEqual(["DD/MM"]);
    expect(r.evidence.firstOver12).toBe(1);
    expect(r.evidence.firstExample).toBe("31/10/2026");
  });
  it("proposes MM/DD when only a second part is above 12", () => {
    expect(inferDateFormat(["10/31/2026"]).candidates).toEqual(["MM/DD"]);
  });
  it("proposes nothing when the file cannot tell", () => {
    expect(inferDateFormat(["01/10/2026"]).candidates).toEqual([]);
    expect(inferDateFormat(["31/10/2026", "10/31/2026"]).candidates).toEqual([]);
  });
});

describe("parseCsv", () => {
  it("handles quotes, embedded commas, newlines and CRLF", () => {
    const r = parseCsv('a,b,c\r\n1,"x, y","line1\nline2"\r\n\r\n2,"say ""hi""",\r\n');
    expect(r.header).toEqual(["a", "b", "c"]);
    expect(r.rows).toEqual([
      ["1", "x, y", "line1\nline2"],
      ["2", 'say "hi"', ""],
    ]);
  });
  it("keeps ragged rows as found", () => {
    expect(parseCsv("a,b\n1\n").rows).toEqual([["1"]]);
  });
});

describe("the sample files", () => {
  for (const file of ["owners-and-receivables.csv", "owners-and-receivables-update.csv"]) {
    it(`${file}: every row has 20 cells and every amount and date is classified`, () => {
      const { header, rows } = parseCsv(readFileSync(`data/${file}`, "utf8"));
      expect(header).toHaveLength(20);
      const amount = header.indexOf("Amount");
      const paid = header.indexOf("Paid");
      const due = header.indexOf("Due Date");
      const amountReasons = new Set<string>();
      for (const r of rows) {
        expect(r).toHaveLength(20);
        const a = parseAmount(r[amount]);
        if (!a.ok) amountReasons.add(a.reason);
        expect(parseAmount(r[paid]).ok).toBe(true);
        const d = parseDate(r[due], "DD/MM");
        if (!d.ok) expect(d.reason).toBe("invalid_date");
      }
      if (file === "owners-and-receivables.csv") {
        expect([...amountReasons].sort()).toEqual(["ambiguous_amount", "empty_amount", "invalid_amount"]);
        expect(inferDateFormat(rows.map((r) => r[due])).candidates).toEqual(["DD/MM"]);
      }
    });
  }
});
