import { describe, expect, it } from "vitest";

import type { Graph } from "@/domain/canvas";
import { advance, answerBranch, canEnrollmentTransition, holdReason, type BranchFacts, type EnrollmentState } from "@/domain/enrollment";

const graph: Graph = {
  steps: {
    s: { type: "start" },
    mail: { type: "send", subject: "Hi", body: "Pay" },
    w: { type: "wait", minutes: 10 },
    b: { type: "branch", question: "replied" },
    e1: { type: "end" },
    e2: { type: "end" },
  },
  edges: { s: { next: "mail" }, mail: { next: "w" }, w: { next: "b" }, b: { yes: "e1", no: "e2" } },
};
const facts: BranchFacts = { replied: false, hasActiveCommitment: false, balanceCents: 0 };
const T0 = new Date("2026-10-14T10:00:00Z");
const min = (m: number) => new Date(T0.getTime() + m * 60_000);
const state = (extra: Partial<EnrollmentState> = {}): EnrollmentState => ({
  status: "running", currentStepId: "w", waitUntil: null, ...extra,
});

describe("advance", () => {
  it("moves from Start, sends at Send, completes at End", () => {
    expect(advance(state({ currentStepId: "s" }), graph, facts, T0)).toEqual({ kind: "move", toStepId: "mail" });
    expect(advance(state({ currentStepId: "mail" }), graph, facts, T0)).toEqual({ kind: "send", stepId: "mail", nextStepId: "w" });
    expect(advance(state({ currentStepId: "e1" }), graph, facts, T0)).toEqual({ kind: "complete" });
  });
  it("fixes the Wait end time on first arrival", () => {
    expect(advance(state(), graph, facts, T0)).toEqual({ kind: "wait_until", until: min(10), first: true });
  });
  it("keeps waiting until the stored end time", () => {
    expect(advance(state({ waitUntil: min(10) }), graph, facts, min(9))).toEqual({ kind: "wait_until", until: min(10), first: false });
    expect(advance(state({ waitUntil: min(10) }), graph, facts, min(10))).toEqual({ kind: "move", toStepId: "b" });
  });
  it("does not stretch the Wait for time spent held: an end time already past moves on at once (TBD-24)", () => {
    // Held from minute 3 to minute 500; released at 500 with the stored end time unchanged.
    expect(advance(state({ waitUntil: min(10) }), graph, facts, min(500))).toEqual({ kind: "move", toStepId: "b" });
  });
  it("sends a Branch down yes or no with the reason", () => {
    const no = advance(state({ currentStepId: "b" }), graph, facts, T0);
    expect(no).toMatchObject({ kind: "move", toStepId: "e2", branch: { question: "replied", answer: false } });
    const yes = advance(state({ currentStepId: "b" }), graph, { ...facts, replied: true }, T0);
    expect(yes).toMatchObject({ kind: "move", toStepId: "e1", branch: { answer: true } });
  });
  it("fails with step_missing when the step is not in the graph or lacks an exit", () => {
    expect(advance(state({ currentStepId: "gone" }), graph, facts, T0)).toMatchObject({ kind: "fail", code: "step_missing" });
    const broken: Graph = { ...graph, edges: { ...graph.edges, mail: {} } };
    expect(advance(state({ currentStepId: "mail" }), broken, facts, T0)).toMatchObject({ kind: "fail", code: "step_missing" });
  });
  it("does nothing for enrollments that are not running", () => {
    for (const status of ["held", "failed", "completed", "cancelled"] as const) {
      expect(advance(state({ status, currentStepId: "s" }), graph, facts, T0)).toEqual({ kind: "none" });
    }
  });
});

describe("answerBranch", () => {
  it("answers replied and has_commitment from the facts", () => {
    expect(answerBranch("replied", { ...facts, replied: true }).answer).toBe(true);
    expect(answerBranch("has_commitment", facts).answer).toBe(false);
    expect(answerBranch("has_commitment", { ...facts, hasActiveCommitment: true }).answer).toBe(true);
  });
  it("treats exactly EUR 1,000.00 as no", () => {
    expect(answerBranch("balance_over_1000", { ...facts, balanceCents: 100_000 }).answer).toBe(false);
    expect(answerBranch("balance_over_1000", { ...facts, balanceCents: 100_001 }).answer).toBe(true);
  });
});

describe("enrollment status changes", () => {
  it("never revives a completed or cancelled enrollment", () => {
    for (const from of ["completed", "cancelled"] as const) {
      for (const to of ["running", "held", "failed", "completed", "cancelled"] as const) {
        expect(canEnrollmentTransition(from, to)).toBe(false);
      }
    }
  });
  it("allows the normal moves", () => {
    expect(canEnrollmentTransition("running", "held")).toBe(true);
    expect(canEnrollmentTransition("held", "running")).toBe(true);
    expect(canEnrollmentTransition("failed", "running")).toBe(true);
    expect(canEnrollmentTransition("running", "completed")).toBe(true);
    expect(canEnrollmentTransition("held", "completed")).toBe(false);
  });
});

describe("holdReason", () => {
  const owner = { email: "a@b.ie", dnc: false, automationPaused: false, stoppedByReply: false, mergedIntoOwnerId: null };
  it("is null for a contactable owner with something to chase", () => {
    expect(holdReason(owner, 100)).toBeNull();
  });
  it("names the reason", () => {
    expect(holdReason({ ...owner, dnc: true }, 100)).toBe("dnc");
    expect(holdReason({ ...owner, automationPaused: true }, 100)).toBe("paused_staff");
    expect(holdReason({ ...owner, automationPaused: true, pausedReason: "deceased" }, 100)).toBe("paused_deceased");
    expect(holdReason({ ...owner, stoppedByReply: true }, 100)).toBe("stopped_by_reply");
    expect(holdReason({ ...owner, email: null }, 100)).toBe("no_usable_email");
  });
  it("holds when the chaseable balance is zero or less", () => {
    expect(holdReason(owner, 0)).toBe("nothing_to_chase");
    expect(holdReason(owner, -500)).toBe("nothing_to_chase");
  });
});
