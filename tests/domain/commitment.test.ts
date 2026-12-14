import { describe, expect, it } from "vitest";

import { addDays, missedInstalments, nextStatus, overCommitted, validatePlan, type PlanInput, type PlanReceivable } from "@/domain/commitment";

const t = new Date("2026-11-23T10:00:00Z"); // Monday 23 Nov 2026, Irish today = 2026-11-23
const rec = (id: number, outstandingCents: number, extra: Partial<PlanReceivable> = {}): PlanReceivable => ({
  id, clientId: 1, outstandingCents, disputed: false, coveredByActive: false, ...extra,
});
const single = (dueDate: string, amountCents = 10000): PlanInput => ({ clientId: 1, kind: "single", instalments: [{ dueDate, amountCents }] });
const codes = (input: PlanInput, receivables = [rec(1, 100000)]) => validatePlan(input, receivables, t).map((e) => e.code);

describe("validatePlan: dates (rule 12)", () => {
  it("rejects a first date of today or yesterday", () => {
    expect(codes(single("2026-11-23"))).toContain("date_not_future");
    expect(codes(single("2026-11-22"))).toContain("date_not_future");
    expect(codes(single("2026-11-24"))).toEqual([]);
  });
  it("accepts day 30 and rejects day 31", () => {
    expect(codes(single("2026-12-23"))).toEqual([]);
    expect(codes(single("2026-12-24"))).toContain("first_too_late");
  });
  it("rejects dates out of order or equal", () => {
    const plan = (a: string, b: string): PlanInput => ({ clientId: 1, kind: "plan", instalments: [{ dueDate: a, amountCents: 100 }, { dueDate: b, amountCents: 100 }] });
    expect(codes(plan("2026-12-10", "2026-12-05"))).toContain("dates_not_increasing");
    expect(codes(plan("2026-12-10", "2026-12-10"))).toContain("dates_not_increasing");
    expect(codes(plan("2026-12-10", "2027-03-10"))).toEqual([]);
  });
  it("only the first instalment is limited to 30 days", () => {
    const plan: PlanInput = { clientId: 1, kind: "plan", instalments: [{ dueDate: "2026-12-01", amountCents: 100 }, { dueDate: "2027-06-01", amountCents: 100 }] };
    expect(codes(plan)).toEqual([]);
  });
  it("rejects dates that are not real", () => {
    expect(codes(single("2026-02-30"))).toContain("bad_date");
  });
});

describe("validatePlan: amounts and shape (rule 11)", () => {
  it("accepts a total equal to the outstanding and rejects one cent more", () => {
    expect(codes(single("2026-12-01", 100000))).toEqual([]);
    expect(codes(single("2026-12-01", 100001))).toContain("total_too_high");
  });
  it("sums the outstanding of every covered receivable", () => {
    expect(codes(single("2026-12-01", 150000), [rec(1, 100000), rec(2, 50000)])).toEqual([]);
  });
  it("allows 12 instalments and rejects 13", () => {
    const many = (n: number): PlanInput => ({
      clientId: 1, kind: "plan",
      instalments: Array.from({ length: n }, (_, i) => ({ dueDate: addDays("2026-12-01", i * 7), amountCents: 100 })),
    });
    expect(codes(many(12))).toEqual([]);
    expect(codes(many(13))).toContain("too_many_instalments");
  });
  it("a single payment has one instalment, a plan at least two", () => {
    const two = [{ dueDate: "2026-12-01", amountCents: 100 }, { dueDate: "2026-12-08", amountCents: 100 }];
    expect(codes({ clientId: 1, kind: "single", instalments: two })).toContain("bad_kind");
    expect(codes({ clientId: 1, kind: "plan", instalments: [two[0]] })).toContain("bad_kind");
  });
  it("rejects zero amounts", () => {
    expect(codes(single("2026-12-01", 0))).toContain("bad_amount");
  });
  it("rejects receivables of another client, not owed, disputed or already covered, and none at all", () => {
    expect(codes(single("2026-12-01"), [rec(1, 100000, { clientId: 2 })])).toContain("wrong_client");
    expect(codes(single("2026-12-01"), [rec(1, 0)])).toContain("not_owed");
    expect(codes(single("2026-12-01"), [rec(1, 100000, { disputed: true })])).toContain("disputed");
    expect(codes(single("2026-12-01"), [rec(1, 100000, { coveredByActive: true })])).toContain("already_covered");
    expect(codes(single("2026-12-01"), [])).toContain("no_receivables");
  });
});

describe("missedInstalments (rule 15)", () => {
  const due = [{ dueDate: "2026-03-02", status: "due" as const }];
  it("is not missed at 23:59 on the third day after, missed from 00:00 on the fourth", () => {
    expect(missedInstalments(due, new Date("2026-03-05T23:59:00Z"))).toHaveLength(0);
    expect(missedInstalments(due, new Date("2026-03-06T00:00:00Z"))).toHaveLength(1);
  });
  it("uses Irish midnight across the clock change (summer time)", () => {
    // Clocks went forward on 2026-03-29. Due 2026-03-30: missed from 2026-04-03 00:00 Irish = 2026-04-02T23:00Z.
    const d = [{ dueDate: "2026-03-30", status: "due" as const }];
    expect(missedInstalments(d, new Date("2026-04-02T22:59:00Z"))).toHaveLength(0);
    expect(missedInstalments(d, new Date("2026-04-02T23:00:00Z"))).toHaveLength(1);
  });
  it("uses Irish midnight in the week the clocks change", () => {
    // Due 2026-03-26 (UTC+0), the 4th day is 2026-03-30 (UTC+1): missed from 2026-03-29T23:00Z.
    const d = [{ dueDate: "2026-03-26", status: "due" as const }];
    expect(missedInstalments(d, new Date("2026-03-29T22:59:00Z"))).toHaveLength(0);
    expect(missedInstalments(d, new Date("2026-03-29T23:00:00Z"))).toHaveLength(1);
  });
  it("ignores paid and already missed instalments", () => {
    const later = new Date("2026-04-01T00:00:00Z");
    expect(missedInstalments([{ dueDate: "2026-03-02", status: "paid" as const }, { dueDate: "2026-03-02", status: "missed" as const }], later)).toHaveLength(0);
  });
});

describe("nextStatus", () => {
  it("active moves to completed, broken or cancelled", () => {
    expect(nextStatus("active", "all_paid")).toBe("completed");
    expect(nextStatus("active", "missed")).toBe("broken");
    expect(nextStatus("active", "cancel")).toBe("cancelled");
  });
  it("broken stays broken when a late payment completes the instalments", () => {
    expect(nextStatus("broken", "all_paid")).toBe("broken");
    expect(nextStatus("broken", "paid_undone")).toBe("broken");
  });
  it("cancelled never moves", () => {
    for (const e of ["all_paid", "missed", "cancel", "paid_undone"] as const) expect(nextStatus("cancelled", e)).toBe("cancelled");
  });
  it("completed goes back to active only when a payment is undone", () => {
    expect(nextStatus("completed", "paid_undone")).toBe("active");
    expect(nextStatus("completed", "missed")).toBe("completed");
    expect(nextStatus("completed", "cancel")).toBe("completed");
  });
});

describe("overCommitted", () => {
  it("warns only when the promise is more than what is outstanding", () => {
    expect(overCommitted(100000, 100000)).toBe(false);
    expect(overCommitted(100000, 99999)).toBe(true);
  });
});
