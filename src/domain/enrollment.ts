// How an enrollment moves through a live automation's graph (pure). The
// service gathers the facts, calls these, then does what they say.

import { canEmail, type EligibilityOwner } from "./eligibility";
import type { BranchQuestion, Graph } from "./canvas";

export type EnrollmentStatus = "running" | "held" | "failed" | "completed" | "cancelled";

const TRANSITIONS: Record<EnrollmentStatus, EnrollmentStatus[]> = {
  running: ["running", "held", "failed", "completed", "cancelled"],
  held: ["running", "cancelled"],
  failed: ["running", "cancelled"],
  completed: [],
  cancelled: [],
};

/** A finished enrollment (completed or cancelled) never comes back; joining again makes a new one. */
export function canEnrollmentTransition(from: EnrollmentStatus, to: EnrollmentStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export type EnrollmentState = {
  status: EnrollmentStatus;
  currentStepId: string;
  /** Set when the Wait step was first reached; never changed while held. */
  waitUntil: Date | null;
};

/** What a Branch needs to know, as of this moment and for the enrollment's Client. */
export type BranchFacts = {
  /** The Owner wrote in after this enrollment started (including replies staff attached). */
  replied: boolean;
  hasActiveCommitment: boolean;
  /** The Owner's balance at the Client, not the chaseable balance. */
  balanceCents: number;
};

export const BALANCE_THRESHOLD_CENTS = 100_000;

export type BranchAnswer = { answer: boolean; because: string };

/** The three Branch questions. Exactly EUR 1,000.00 is "no". */
export function answerBranch(question: BranchQuestion, facts: BranchFacts): BranchAnswer {
  switch (question) {
    case "replied":
      return { answer: facts.replied, because: facts.replied ? "the owner has written in since joining" : "no reply since joining" };
    case "has_commitment":
      return {
        answer: facts.hasActiveCommitment,
        because: facts.hasActiveCommitment ? "there is an active commitment" : "there is no active commitment",
      };
    case "balance_over_1000":
      return {
        answer: facts.balanceCents > BALANCE_THRESHOLD_CENTS,
        because: `balance is ${facts.balanceCents} cents; the line is ${BALANCE_THRESHOLD_CENTS}`,
      };
  }
}

export type Advance =
  /** Not a state that moves (held, failed, finished). */
  | { kind: "none" }
  /** The current step is a Send: the service checks the window and the daily cap, sends, then moves to `nextStepId`. */
  | { kind: "send"; stepId: string; nextStepId: string }
  /** A Wait that is not over; run again at `until`. `first` when this is the first arrival (store `until`). */
  | { kind: "wait_until"; until: Date; first: boolean }
  /** Go to another step now; `branch` records a Branch's question and answer. */
  | { kind: "move"; toStepId: string; branch?: { question: BranchQuestion } & BranchAnswer }
  | { kind: "complete" }
  | { kind: "fail"; code: "step_missing"; message: string };

/** The next thing to do for a running enrollment at app time `t`. */
export function advance(enrollment: EnrollmentState, graph: Graph, facts: BranchFacts, t: Date): Advance {
  if (enrollment.status !== "running") return { kind: "none" };
  const step = graph.steps[enrollment.currentStepId];
  const exits = graph.edges[enrollment.currentStepId];
  if (!step) {
    return { kind: "fail", code: "step_missing", message: `Step ${enrollment.currentStepId} is not in this automation` };
  }
  const missing = (exit: string): Advance => ({
    kind: "fail",
    code: "step_missing",
    message: `Step ${enrollment.currentStepId} has no "${exit}" exit in this automation`,
  });
  switch (step.type) {
    case "end":
      return { kind: "complete" };
    case "start": {
      const to = exits?.next;
      return to ? { kind: "move", toStepId: to } : missing("next");
    }
    case "send": {
      const to = exits?.next;
      return to ? { kind: "send", stepId: enrollment.currentStepId, nextStepId: to } : missing("next");
    }
    case "wait": {
      const to = exits?.next;
      if (!to) return missing("next");
      // The end time is fixed on first arrival, so time spent held does not extend it,
      // and when it has passed by the time we look again, we go on at once.
      if (enrollment.waitUntil === null) {
        return { kind: "wait_until", until: new Date(t.getTime() + step.minutes * 60_000), first: true };
      }
      if (t.getTime() >= enrollment.waitUntil.getTime()) return { kind: "move", toStepId: to };
      return { kind: "wait_until", until: enrollment.waitUntil, first: false };
    }
    case "branch": {
      const result = answerBranch(step.question, facts);
      const to = exits?.[result.answer ? "yes" : "no"];
      return to
        ? { kind: "move", toStepId: to, branch: { question: step.question, ...result } }
        : missing(result.answer ? "yes" : "no");
    }
  }
}

export type HoldCode =
  | "dnc"
  | "paused_staff"
  | "paused_deceased"
  | "stopped_by_reply"
  | "no_usable_email"
  | "nothing_to_chase";

export type HoldOwner = EligibilityOwner & { pausedReason?: "staff" | "deceased" | null };

/** Why this enrollment must wait, or null when it may go on. `chaseableCents` is the Client's chaseable balance. */
export function holdReason(owner: HoldOwner, chaseableCents: number): HoldCode | "merged" | null {
  const eligibility = canEmail(owner, "automation");
  if (!eligibility.ok) {
    switch (eligibility.reason) {
      case "paused":
        return owner.pausedReason === "deceased" ? "paused_deceased" : "paused_staff";
      case "merged":
        return "merged";
      default:
        return eligibility.reason;
    }
  }
  return chaseableCents <= 0 ? "nothing_to_chase" : null;
}
