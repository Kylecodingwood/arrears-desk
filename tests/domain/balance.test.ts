import { describe, expect, it } from "vitest";

import {
  archivedAmounts, chaseableBalance, chaseableReceivables, clientBalances, dueStatus, sortKeyForOwner, unitBalance,
  type BalanceReceivable, type Coverage,
} from "@/domain/balance";

const TODAY = "2026-10-15";

function r(id: number, outstandingCents: number, extra: Partial<BalanceReceivable> = {}): BalanceReceivable {
  return { id, clientId: 1, unitId: 1, outstandingCents, dueDate: "2026-10-01", disputed: false, unitSold: false, unitArchived: false, ...extra };
}
const ids = (list: BalanceReceivable[]) => list.map((x) => x.id);
const cover = (receivableId: number, commitmentStatus: Coverage["commitmentStatus"], outstandingAtRecordCents: number): Coverage => ({
  receivableId, commitmentStatus, outstandingAtRecordCents,
});

describe("balances", () => {
  it("Orla McCarthy: an overpayment and a credit note take the balance below zero", () => {
    // D-1112 overpaid by 125.00, D-1119 credit note of 120.00, nothing else owed at Liffey
    const orla = [r(1, -12500, { clientId: 2 }), r(2, -12000, { clientId: 2 })];
    expect(clientBalances(orla)).toEqual([{ clientId: 2, balanceCents: -24500 }]);
    expect(chaseableBalance(orla, TODAY, [])).toBeLessThanOrEqual(0);
  });

  it("a Unit's balance leaves out archived Units and adds the rest", () => {
    expect(unitBalance([r(1, 10000), r(2, 2500)])).toBe(12500);
    expect(unitBalance([r(1, 10000, { unitArchived: true })])).toBe(0);
  });

  it("keeps each Client apart and never offsets one against another", () => {
    const list = [r(1, 30000, { clientId: 1 }), r(2, -10000, { clientId: 2 }), r(3, 5000, { clientId: 1 })];
    expect(clientBalances(list)).toEqual([{ clientId: 1, balanceCents: 35000 }, { clientId: 2, balanceCents: -10000 }]);
  });

  it("archived Units are listed apart and not in the balance", () => {
    const list = [r(1, 10000), r(2, 7000, { unitArchived: true })];
    expect(clientBalances(list)).toEqual([{ clientId: 1, balanceCents: 10000 }]);
    expect(archivedAmounts(list)).toEqual([{ clientId: 1, balanceCents: 7000 }]);
  });

  it("sorts by the positive Client balances added up", () => {
    expect(sortKeyForOwner([{ clientId: 1, balanceCents: 30000 }, { clientId: 2, balanceCents: -10000 }])).toBe(30000);
    expect(sortKeyForOwner([{ clientId: 1, balanceCents: 30000 }, { clientId: 2, balanceCents: 5000 }])).toBe(35000);
    expect(sortKeyForOwner([{ clientId: 2, balanceCents: -24500 }])).toBe(0);
  });
});

describe("what may be chased", () => {
  it("leaves out archived, disputed, not-yet-due and sold Receivables", () => {
    const list = [
      r(1, 1000), r(2, 1000, { unitArchived: true }), r(3, 1000, { disputed: true }),
      r(4, 1000, { dueDate: "2026-10-16" }), r(5, 1000, { unitSold: true }),
    ];
    expect(ids(chaseableReceivables(list, TODAY, []))).toEqual([1]);
    expect(chaseableBalance(list, TODAY, [])).toBe(1000);
  });

  it("a Receivable is chaseable on its due day (TBD-27) but not the day before", () => {
    expect(ids(chaseableReceivables([r(1, 1000, { dueDate: TODAY })], TODAY, []))).toEqual([1]);
    expect(ids(chaseableReceivables([r(1, 1000, { dueDate: "2026-10-16" })], TODAY, []))).toEqual([]);
  });

  it("an active commitment holds off the Receivables it covers and no others", () => {
    const list = [r(1, 1000), r(2, 2000)];
    expect(ids(chaseableReceivables(list, TODAY, [cover(1, "active", 1000)]))).toEqual([2]);
  });

  it("a broken or cancelled commitment holds off nothing", () => {
    const list = [r(1, 1000), r(2, 2000)];
    expect(ids(chaseableReceivables(list, TODAY, [cover(1, "broken", 1000), cover(2, "cancelled", 2000)]))).toEqual([1, 2]);
  });

  it("a completed commitment holds off chasing until the file shows a payment (D-12)", () => {
    // recorded at 1000; the file still says 1000 outstanding, so staff marking instalments paid changed nothing
    expect(ids(chaseableReceivables([r(1, 1000)], TODAY, [cover(1, "completed", 1000)]))).toEqual([]);
    // the file now says 1100 (charge went up): still not lower than recorded
    expect(ids(chaseableReceivables([r(1, 1100)], TODAY, [cover(1, "completed", 1000)]))).toEqual([]);
    // the file shows part paid: outstanding fell below the record, chasing resumes
    expect(ids(chaseableReceivables([r(1, 400)], TODAY, [cover(1, "completed", 1000)]))).toEqual([1]);
  });

  it("sums per Receivable, so a credit note offsets what is owed in the same Client", () => {
    expect(chaseableBalance([r(1, 5000), r(2, -5000)], TODAY, [])).toBe(0);
  });
});

describe("due status", () => {
  it("says settled, overpaid, due in N days or N days overdue", () => {
    expect(dueStatus(0, "2026-10-01", TODAY)).toEqual({ kind: "settled" });
    expect(dueStatus(-12500, "2026-10-01", TODAY)).toEqual({ kind: "overpaid" });
    expect(dueStatus(5000, "2026-10-01", "2026-10-15")).toEqual({ kind: "overdue", days: 14 });
    expect(dueStatus(5000, "2026-10-20", TODAY)).toEqual({ kind: "due_in", days: 5 });
    expect(dueStatus(5000, TODAY, TODAY)).toEqual({ kind: "due_in", days: 0 });
  });
});
