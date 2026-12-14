import { describe, expect, it } from "vitest";

import { chaseableBalance, chaseableReceivables, type BalanceReceivable, type Coverage } from "@/domain/balance";
import { answerBranch, holdReason } from "@/domain/enrollment";
import { irishDate } from "@/lib/irish-time";
import { inSendWindow, nextDayWindowStart, nextWindowStart } from "@/domain/schedule";
import { canEmail, type EligibilityOwner, type EmailKind } from "@/domain/eligibility";
import { suggestMerges, type MergePerson } from "@/domain/merge";
import { parseAmount, parseDate } from "@/domain/parse";
import { matchInbound, type InboundLookup } from "@/domain/inbound";
import { recipientsForUnit } from "@/domain/recipients";
import { missedInstalments, validatePlan, type PlanInput, type PlanReceivable } from "@/domain/commitment";
import { reconcile, type ColumnMapping, type LedgerSnapshot } from "@/domain/reconcile";

// One entry per rule in PRODUCT_RULES.md, asserted on the pure domain functions. The parts of a rule that need
// the database (a reply appearing within a minute, one active commitment per Client, notes shown on the Owner
// page, the daily slot across automations) are asserted by the scripts in scripts/scenarios.

const usable: EligibilityOwner = {
  email: "a@example.com", dnc: false, automationPaused: false, stoppedByReply: false, mergedIntoOwnerId: null,
};

describe("PRODUCT_RULES.md", () => {
  describe("Importing", () => {
    it("Rule 1: ambiguous numbers or dates (1.340,00, 10/01/2026) are never guessed: skip with a reason or ask", () => {
      expect(parseAmount("1.340,00")).toEqual({ ok: false, reason: "ambiguous_amount" });
      expect(parseDate("10/01/2026", null)).toEqual({ ok: false, reason: "ambiguous_date" });
      expect(parseDate("31/09/2026", "DD/MM")).toEqual({ ok: false, reason: "invalid_date" });
    });
    it("Rule 2: a shared email address never merges two people; staff confirm suggested merges", () => {
      const p = (name: string, nameKey: string, unit: string, email: string): MergePerson => ({
        anchor: `harbour|${unit}|${nameKey}`, nameKey, name, clientName: "Harbour", unitRef: unit, ownerId: null,
        inFile: true, email, phone: null, address: null,
      });
      // different people, one inbox: no suggestion
      expect(suggestMerges([p("Una Daly", "una daly", "N05", "x@example.com"), p("Liam Gallagher", "liam gallagher", "M101", "x@example.com")])).toEqual([]);
      // the same name on two Units is only a suggestion, with the email as evidence
      const [s] = suggestMerges([p("Aoife Byrne", "aoife byrne", "S05", "a@example.com"), p("Aoife Byrne", "aoife byrne", "N06", "a@example.com")]);
      expect(s.evidence.email).toBe("same");
    });
    it("Rule 3: importing the same or a corrected file updates and never duplicates Owners, Units or Receivables", () => {
      const mapping: ColumnMapping = { client: 0, development: 1, unitRef: 2, owner1: 3, demandRef: 4, amount: 5, dueDate: 6 };
      const rows = [["Acme", "Oak", "U-1", "Mary Doyle", "D-1", "100.00", "2026-10-01"]];
      const existing: LedgerSnapshot = {
        clients: [{ id: 1, name: "Acme", nameKey: "acme" }],
        developments: [{ id: 1, clientId: 1, name: "Oak", nameKey: "oak" }],
        units: [{ id: 1, clientId: 1, developmentId: 1, unitRef: "U-1", isSold: false, archived: false }],
        owners: [{
          id: 10, displayName: "Mary Doyle", nameKey: "mary doyle", email: null, emailStatus: "missing" as const,
          phone: null, phoneStatus: "missing" as const, address: null, dnc: false, deceased: false,
        }],
        ownerships: [{ unitId: 1, ownerId: 10, filePosition: 1 }],
        endedOwnerships: [],
        receivables: [{
          id: 100, clientId: 1, unitId: 1, demandRef: "D-1", demandType: "", period: null, amountCents: 10000,
          paidCents: 0, dueDate: "2026-10-01", notes: null, disputed: false,
        }],
      };
      const run = (r: string[][]) => reconcile({
        rows: r, mapping, dateFormat: "DD/MM", existing, prevRows: [], overrides: [], decisions: [], suggestions: [],
      }).plan;
      const noNew = (p: ReturnType<typeof run>) => [p.newClients, p.newDevelopments, p.newUnits].every((x) => x.length === 0)
        && p.owners.every((o) => o.existingId === 10) && p.receivables.every((r) => r.op === "update");
      const same = run(rows);
      expect(noNew(same)).toBe(true);
      expect(same.receivables.every((r) => r.existingId === 100)).toBe(true);
      const corrected = run([["Acme", "Oak", "U-1", "Mary Doyle", "D-1", "120.00", "2026-10-01"]]);
      expect(noNew(corrected)).toBe(true);
      expect(corrected.receivables).toHaveLength(1);
    });
    it("Rule 4: do-not-contact, disputed, deceased and sold notes are kept, shown, and change what is allowed", () => {
      const mapping: ColumnMapping = { client: 0, development: 1, unitRef: 2, owner1: 3, demandRef: 4, amount: 5, dueDate: 6, notes: 7 };
      const rows = [
        ["Acme", "Oak", "U-1", "Mary Doyle", "D-1", "10.00", "2026-10-01", "DNC - solicitor acting"],
        ["Acme", "Oak", "U-2", "Tom Ryan", "D-2", "10.00", "2026-10-01", "Disputed - leak"],
        ["Acme", "Oak", "U-3", "Ann Kelly", "D-3", "10.00", "2026-10-01", "Owner deceased"],
        ["Acme", "Oak", "U-4", "Joe Byrne", "D-4", "10.00", "2026-10-01", "Owner sold unit"],
      ];
      const { plan } = reconcile({
        rows, mapping, dateFormat: null,
        existing: { clients: [], developments: [], units: [], owners: [], ownerships: [], endedOwnerships: [], receivables: [] },
        prevRows: [], overrides: [], decisions: [], suggestions: [],
      });
      expect(plan.ownerFlags.map((f) => f.flag).sort()).toEqual(["deceased", "dnc"]);
      expect(plan.ownerFlags.find((f) => f.flag === "dnc")?.note).toBe("DNC - solicitor acting");
      expect(plan.receivableDisputed.map((d) => d.demandRef)).toEqual(["D-2"]);
      expect(plan.unitSold.map((u) => u.unitKey)).toEqual(["acme|U-4"]);
      expect(plan.receivables.map((r) => r.notes)).toContain("Owner sold unit");
    });
  });

  describe("Messaging owners", () => {
    it("Rule 5: do not contact blocks every email, manual or automated; commitments can still be recorded", () => {
      const dnc = { ...usable, dnc: true };
      for (const kind of ["manual", "automation", "confirmation"] as EmailKind[]) {
        expect(canEmail(dnc, kind)).toEqual({ ok: false, reason: "dnc" });
      }
      expect(canEmail(usable, "manual")).toEqual({ ok: true });
    });
    it("Rule 6: messages to joint owners go to each with a usable email; each reply belongs to its sender", () => {
      const { recipients, skipped } = recipientsForUnit([
        { ownerId: 1, ...usable, email: "niamh@example.com" },
        { ownerId: 2, ...usable, email: null },
        { ownerId: 3, ...usable, email: "emer@example.com" },
      ]);
      expect(recipients.map((r) => r.ownerId)).toEqual([1, 3]);
      expect(skipped).toEqual([{ ownerId: 2, reason: "no_usable_email" }]);
    });
    it("Rule 7: a reply is matched to its Owner and the email it answers; one that cannot be placed is unmatched, not dropped", () => {
      // Every email is redirected to one mailbox, so the sender says little: the reply token comes first.
      const lookup: InboundLookup = {
        byReplyToken: (t) => (t === "a".repeat(32) ? { messageId: 10, ownerId: 1 } : t === "b".repeat(32) ? { messageId: 11, ownerId: 2 } : null),
        byRfcMessageId: () => null,
        ownerIdsByEmail: (e) => (e === "shared@example.com" ? [1, 2] : []),
      };
      const from = "shared@example.com";
      expect(matchInbound({ from, to: [`reply+${"a".repeat(32)}@in.example.com`], headers: {} }, lookup))
        .toEqual({ matched: true, via: "reply_token", ownerId: 1, inReplyToMessageId: 10 });
      // joint owners behind one address: each reply goes to the person whose email it answers
      expect(matchInbound({ from, to: [`reply+${"b".repeat(32)}@in.example.com`], headers: {} }, lookup))
        .toMatchObject({ matched: true, ownerId: 2, inReplyToMessageId: 11 });
      expect(matchInbound({ from, to: ["info@in.example.com"], headers: {} }, lookup))
        .toEqual({ matched: false, reason: "sender_shared_by_owners" });
      expect(matchInbound({ from: "who@example.com", to: ["info@in.example.com"], headers: {} }, lookup))
        .toEqual({ matched: false, reason: "no_token_and_unknown_sender" });
    });
  });

  describe("Automations", () => {
    it("Rule 8 (balance, disputes, due dates): nothing to chase at zero or less, or for disputed or not-yet-due Receivables", () => {
      const r = (id: number, outstandingCents: number, extra: Partial<BalanceReceivable> = {}): BalanceReceivable => ({
        id, clientId: 1, unitId: 1, outstandingCents, dueDate: "2026-10-01", disputed: false, unitSold: false, unitArchived: false, ...extra,
      });
      expect(chaseableBalance([r(1, 5000), r(2, -12500)], "2026-10-15", [])).toBeLessThanOrEqual(0);
      expect(chaseableReceivables([r(1, 5000, { disputed: true })], "2026-10-15", [])).toEqual([]);
      expect(chaseableReceivables([r(1, 5000, { dueDate: "2026-10-16" })], "2026-10-15", [])).toEqual([]);
      expect(chaseableReceivables([r(1, 5000, { dueDate: "2026-10-15" })], "2026-10-15", [])).toHaveLength(1);
    });
    it("Rule 8 (do not contact): automations never email a do-not-contact Owner", () => {
      expect(canEmail({ ...usable, dnc: true }, "automation")).toEqual({ ok: false, reason: "dnc" });
    });
    it("Rule 9 (hours): automated email only Mon-Sat 08:00 to before 20:00 Irish time", () => {
      expect(inSendWindow(new Date("2026-03-28T19:59:00Z"))).toBe(true);
      expect(inSendWindow(new Date("2026-03-28T20:00:00Z"))).toBe(false);
      expect(inSendWindow(new Date("2026-03-27T07:59:00Z"))).toBe(false);
      expect(inSendWindow(new Date("2026-03-29T12:00:00Z"))).toBe(false);
      expect(nextWindowStart(new Date("2026-03-28T20:00:00Z"))).toEqual(new Date("2026-03-30T07:00:00Z"));
    });
    it("Rule 9 (one per day): an Owner gets at most one automated email per Irish day", () => {
      // The day is the Irish one: 23:30 UTC in summer is already the next day in Ireland.
      expect(irishDate(new Date("2026-07-01T22:59:00Z"))).toBe("2026-07-01");
      expect(irishDate(new Date("2026-07-01T23:00:00Z"))).toBe("2026-07-02");
      // A second email the same day waits for the next window start, skipping Sunday.
      expect(nextDayWindowStart(new Date("2026-11-23T10:00:00Z"))).toEqual(new Date("2026-11-24T08:00:00Z"));
      expect(nextDayWindowStart(new Date("2026-11-28T10:00:00Z"))).toEqual(new Date("2026-11-30T08:00:00Z"));
    });
    it("Rule 10: an Owner who replies gets no automated email until staff resume them", () => {
      const replied = { ...usable, stoppedByReply: true };
      expect(canEmail(replied, "automation")).toEqual({ ok: false, reason: "stopped_by_reply" });
      expect(holdReason(replied, 5000)).toBe("stopped_by_reply");
      // staff resuming clears the stop; a manual email was never blocked by it
      expect(holdReason(usable, 5000)).toBeNull();
      expect(canEmail(replied, "manual").ok).toBe(true);
    });
    it("Rule 10: a matched or attached reply sets the stop, which holds the Owner's enrollments (scenario inbound-webhook)", () => {
      // The stop itself is written by the service (see scripts/scenarios/inbound-webhook.ts and unmatched-attach.ts);
      // here, the rule's consequence: once the flag is set, automated email is refused and running enrollments hold.
      const owner = { ...usable, stoppedByReply: true };
      expect(canEmail(owner, "automation")).toEqual({ ok: false, reason: "stopped_by_reply" });
      expect(holdReason(owner, 5000)).toBe("stopped_by_reply");
      expect(canEmail(owner, "confirmation").ok).toBe(true);
    });
  });

  describe("Commitments", () => {
    const now = new Date("2026-11-23T10:00:00Z");
    const owed: PlanReceivable[] = [
      { id: 1, clientId: 1, outstandingCents: 10000, disputed: false, coveredByActive: false },
      { id: 2, clientId: 1, outstandingCents: 5000, disputed: false, coveredByActive: false },
      { id: 3, clientId: 2, outstandingCents: 5000, disputed: false, coveredByActive: false },
    ];
    const days = (n: number) => new Date(Date.UTC(2026, 10, 23 + n)).toISOString().slice(0, 10);
    const plan = (receivableIds: number[], instalments: PlanInput["instalments"], kind: PlanInput["kind"] = "plan") =>
      ({ input: { clientId: 1, kind, instalments } satisfies PlanInput, receivables: owed.filter((r) => receivableIds.includes(r.id)) });
    const codes = (p: ReturnType<typeof plan>, t = now) => validatePlan(p.input, p.receivables, t).map((e) => e.code);
    const steps = (n: number, each = 100) => Array.from({ length: n }, (_, i) => ({ dueDate: days(i + 1), amountCents: each }));

    it("Rule 11: one date or up to 12 instalments, specific Receivables of one Client, total <= outstanding", () => {
      expect(codes(plan([1, 2], [{ dueDate: days(5), amountCents: 15000 }], "single"))).toEqual([]);
      expect(codes(plan([1], steps(12)))).toEqual([]);
      expect(codes(plan([1], steps(13)))).toContain("too_many_instalments");
      expect(codes(plan([1, 3], steps(2)))).toContain("wrong_client");
      expect(codes(plan([1], [{ dueDate: days(5), amountCents: 10001 }], "single"))).toContain("total_too_high");
      expect(codes(plan([1], [{ dueDate: days(5), amountCents: 10000 }], "single"))).toEqual([]);
      expect(codes(plan([], steps(2)))).toContain("no_receivables");
    });
    it("Rule 12: instalment dates are in the future, in order, the first within 30 days", () => {
      expect(codes(plan([1], [{ dueDate: days(0), amountCents: 100 }, { dueDate: days(5), amountCents: 100 }]))).toContain("date_not_future");
      expect(codes(plan([1], [{ dueDate: days(9), amountCents: 100 }, { dueDate: days(5), amountCents: 100 }]))).toContain("dates_not_increasing");
      expect(codes(plan([1], [{ dueDate: days(5), amountCents: 100 }, { dueDate: days(5), amountCents: 100 }]))).toContain("dates_not_increasing");
      expect(codes(plan([1], [{ dueDate: days(30), amountCents: 100 }, { dueDate: days(60), amountCents: 100 }]))).toEqual([]);
      expect(codes(plan([1], [{ dueDate: days(31), amountCents: 100 }, { dueDate: days(60), amountCents: 100 }]))).toContain("first_too_late");
    });
    it("Rule 13: at most one active commitment per Owner per Client", () => {
      // The check is a unique index (commitment_one_active_per_client_uq) so two clicks at once cannot both win;
      // the commitment scenario records a second one and sees the refusal. Here: a Receivable covered by an
      // active commitment cannot be covered by another.
      const covered = [{ ...owed[0], coveredByActive: true }];
      expect(validatePlan(plan([1], steps(2)).input, covered, now).map((e) => e.code)).toContain("already_covered");
    });
    it("Rule 14: an active commitment stops automations chasing its Receivables, but not others", () => {
      const r = (id: number): BalanceReceivable => ({
        id, clientId: 1, unitId: 1, outstandingCents: 5000, dueDate: "2026-10-01", disputed: false, unitSold: false, unitArchived: false,
      });
      const active: Coverage[] = [{ receivableId: 1, commitmentStatus: "active", outstandingAtRecordCents: 5000 }];
      expect(chaseableReceivables([r(1), r(2)], "2026-10-15", active).map((x) => x.id)).toEqual([2]);
      // with everything covered there is nothing to chase, so the enrollment waits
      expect(holdReason(usable, chaseableBalance([r(1)], "2026-10-15", active))).toBe("nothing_to_chase");
      // a broken commitment holds nothing
      expect(chaseableReceivables([r(1)], "2026-10-15", [{ ...active[0], commitmentStatus: "broken" }])).toHaveLength(1);
      // and a Branch can ask whether there is one
      expect(answerBranch("has_commitment", { replied: false, hasActiveCommitment: true, balanceCents: 0 }).answer).toBe(true);
    });
    it("Rule 15: an instalment unpaid 3 days after its date is missed and the commitment is broken", () => {
      const due = [{ seq: 1, dueDate: "2026-11-30", status: "due" as const }];
      expect(missedInstalments(due, new Date("2026-12-03T23:59:00Z"))).toEqual([]);
      expect(missedInstalments(due, new Date("2026-12-04T00:00:00Z")).map((i) => i.seq)).toEqual([1]);
      expect(missedInstalments([{ ...due[0], status: "paid" as const }], new Date("2026-12-10T00:00:00Z"))).toEqual([]);
    });
    it("Rule 16: recording a commitment sends commitment-confirmation unless do not contact", () => {
      expect(canEmail(usable, "confirmation").ok).toBe(true);
      expect(canEmail({ ...usable, dnc: true }, "confirmation")).toEqual({ ok: false, reason: "dnc" });
      const { recipients, skipped } = recipientsForUnit([{ ownerId: 1, ...usable }, { ownerId: 2, ...usable, dnc: true }], "confirmation");
      expect(recipients.map((r) => r.ownerId)).toEqual([1]);
      expect(skipped).toEqual([{ ownerId: 2, reason: "dnc" }]);
    });
  });
});
