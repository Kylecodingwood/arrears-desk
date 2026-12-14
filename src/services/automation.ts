// Automations: drafts, validation, going live and stopping, and the template
// preview. Each function reads `now()` once and runs at most one write
// transaction. Running enrollments is a separate concern.
import { randomUUID } from "node:crypto";

import {
  activate, cancelOpenEnrollments, claimDueEnrollments, getAutomationRecord, getEnrollment, hasActiveCommitment,
  hasInboundSince, insertAutomation, insertEnrollment, openEnrollmentOwnerIds, listAutomationSummaries, listEnrollmentsOfAutomation,
  listEnrollmentsOfOwner, lockAutomationRecord, lockEnrollment, lockOpenEnrollmentsForOwner, ownerIdsWithOpenEnrollments,
  saveEnrollment, stateOf, stop, updateDraft, type AutomationRecord, type AutomationSummary, type EnrollmentRecord,
  type EnrollmentState, type EnrollmentRow,
} from "@/db/automation";
import { listCoOwners, listCoverage, listOwnerships, listReceivablesOfUnits } from "@/db/ledger";
import { getOwnerRecord, lockOwner, type OwnerRecord } from "@/db/owners";
import { ConflictError, withTx, type Tx } from "@/db/tx";
import { chaseableBalance, clientBalances, type BalanceReceivable } from "@/domain/balance";
import {
  BRANCH_QUESTION_LABELS, canTransition, toGraph, validateCanvas, type Canvas, type CanvasValidation, type Graph,
} from "@/domain/canvas";
import type { BlockedReason } from "@/domain/eligibility";
import { advance, holdReason, type BranchFacts, type HoldCode } from "@/domain/enrollment";
import { inSendWindow, nextDayWindowStart, nextWindowStart } from "@/domain/schedule";
import { placeholdersIn } from "@/domain/templates";
import { now } from "@/lib/clock";
import { irishDate } from "@/lib/irish-time";
import { log } from "@/lib/log";
import { fail, ok, type Result } from "@/lib/result";
import { previewManualSend, sendAutomationStep } from "@/services/messaging";
import { appendTimeline } from "@/services/timeline";

/** Runs `fn` in one transaction; a lost race on a state update becomes a refusal. */
async function inTx<T>(fn: (tx: Tx) => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await withTx(fn);
  } catch (error) {
    if (error instanceof ConflictError) return fail("conflict", "This was changed by someone else. Reload and try again.");
    throw error;
  }
}

/** A new draft is the smallest valid flow: Start connected straight to End. */
export const STARTER_CANVAS: Canvas = {
  nodes: [
    { id: "start", type: "start", position: { x: 0, y: 120 }, data: { label: "Start" } },
    { id: "end", type: "end", position: { x: 700, y: 120 }, data: { label: "End" } },
  ],
  edges: [{ id: "start-end", source: "start", target: "end", sourceHandle: null }],
};

/** Parses what the page sent; anything that is not a canvas is `canvas_malformed`. */
export function parseCanvas(json: string): Canvas | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { nodes, edges } = value as { nodes?: unknown; edges?: unknown };
  if (!Array.isArray(nodes) || !Array.isArray(edges)) return null;
  const nodesOk = nodes.every((n) => typeof n === "object" && n !== null && typeof n.id === "string" && typeof n.type === "string");
  const edgesOk = edges.every((e) => typeof e === "object" && e !== null && typeof e.source === "string" && typeof e.target === "string");
  return nodesOk && edgesOk ? (value as Canvas) : null;
}

export async function listAutomations(): Promise<Result<AutomationSummary[]>> {
  return ok(await listAutomationSummaries());
}

export async function createDraft(input: { name: string }): Promise<Result<{ automationId: number }>> {
  const t = await now();
  const name = input.name.trim();
  if (name === "") return fail("name_required", "Give the automation a name.");
  return inTx(async (tx) => {
    const automationId = await insertAutomation(tx, { name, canvas: STARTER_CANVAS, validation: validateCanvas(STARTER_CANVAS), at: t });
    return ok({ automationId });
  });
}

export async function getAutomation(input: { automationId: number }): Promise<
  Result<{ automation: AutomationRecord; enrollments: EnrollmentRow[] }>
> {
  const automation = await getAutomationRecord(input.automationId);
  if (!automation) return fail("not_found", `Automation ${input.automationId} does not exist.`);
  return ok({ automation, enrollments: await listEnrollmentsOfAutomation(input.automationId) });
}

/** A draft may be saved with problems; the validation result is stored and returned so staff can see what to fix. */
export async function saveDraft(input: {
  automationId: number;
  name: string;
  canvas: Canvas;
}): Promise<Result<{ validation: CanvasValidation }>> {
  const t = await now();
  const name = input.name.trim();
  if (name === "") return fail("name_required", "Give the automation a name.");
  const validation = validateCanvas(input.canvas);
  return inTx(async (tx) => {
    const current = await lockAutomationRecord(tx, input.automationId);
    if (!current) return fail("not_found", `Automation ${input.automationId} does not exist.`);
    if (!canTransition(current.status, "edit")) {
      return fail("not_draft", "A live or stopped automation cannot be edited. Copy it as a draft to change it.");
    }
    if (!(await updateDraft(tx, input.automationId, { name, canvas: input.canvas, validation, at: t }))) {
      return fail("not_draft", "A live or stopped automation cannot be edited. Copy it as a draft to change it.");
    }
    return ok({ validation });
  });
}

/** Renders a Send step's text with a real Owner's data; with no Owner, only lists the placeholders it uses. */
export async function previewTemplate(input: {
  subject: string;
  body: string;
  ownerId?: number;
  clientId?: number;
}): Promise<Result<{ subject: string; body: string; missingVars: string[] }>> {
  const used = [...new Set([...placeholdersIn(input.subject), ...placeholdersIn(input.body)])];
  if (input.ownerId === undefined) return ok({ subject: input.subject, body: input.body, missingVars: used });
  let clientId = input.clientId;
  if (clientId === undefined) {
    clientId = (await listOwnerships([input.ownerId])).find((o) => o.endedAt === null && !o.archived)?.clientId;
    if (clientId === undefined) return fail("no_client", "This owner has no current unit to preview with.");
  }
  const preview = await previewManualSend({ ownerId: input.ownerId, clientId, subject: input.subject, body: input.body });
  if (!preview.ok) {
    const missing = (preview.detail as { missing?: string[] } | undefined)?.missing;
    return missing ? ok({ subject: input.subject, body: input.body, missingVars: missing }) : preview;
  }
  return ok({ subject: preview.value.rendered.subject, body: preview.value.rendered.body, missingVars: [] });
}

/** Validates again, writes the graph and goes live. An invalid canvas stays a draft, with the problems saved. */
export async function activateAutomation(input: { automationId: number }): Promise<Result<{ validation: CanvasValidation }>> {
  const t = await now();
  return inTx(async (tx) => {
    const current = await lockAutomationRecord(tx, input.automationId);
    if (!current) return fail("not_found", `Automation ${input.automationId} does not exist.`);
    if (!canTransition(current.status, "activate")) return fail("not_draft", "Only a draft can be turned on.");
    const validation = validateCanvas(current.canvas);
    if (!validation.ok) {
      await updateDraft(tx, current.id, { name: current.name, canvas: current.canvas, validation, at: t });
      return fail("validation_failed", "Fix the problems listed before turning this on.", validation);
    }
    await activate(tx, current.id, { canvas: current.canvas, validation, graph: toGraph(current.canvas), at: t });
    return ok({ validation });
  });
}

/** live -> stopped for good; owners still in it are taken out. Emails already sending are not recalled. */
export async function stopAutomation(input: { automationId: number }): Promise<Result<{ cancelledEnrollments: number }>> {
  const t = await now();
  return inTx(async (tx) => {
    const current = await lockAutomationRecord(tx, input.automationId);
    if (!current) return fail("not_found", `Automation ${input.automationId} does not exist.`);
    if (!canTransition(current.status, "stop")) return fail("not_live", "Only a live automation can be stopped.");
    await stop(tx, current.id, t);
    const cancelled = await cancelOpenEnrollments(tx, current.id, t);
    for (const e of cancelled) {
      await appendTimeline({
        tx, ownerId: e.ownerId, type: "enrollment.cancelled", at: t, refs: { enrollmentId: e.id },
        summary: `${current.name} was stopped`,
      });
    }
    return ok({ cancelledEnrollments: cancelled.length });
  });
}

/** A new draft with the same canvas; the source (usually live or stopped) is untouched. */
export async function copyAsDraft(input: { automationId: number; name: string }): Promise<Result<{ automationId: number }>> {
  const t = await now();
  const name = input.name.trim();
  if (name === "") return fail("name_required", "Give the copy a name.");
  return inTx(async (tx) => {
    const source = await lockAutomationRecord(tx, input.automationId);
    if (!source) return fail("not_found", `Automation ${input.automationId} does not exist.`);
    const automationId = await insertAutomation(tx, {
      name, canvas: source.canvas, validation: validateCanvas(source.canvas), copiedFromId: source.id, at: t,
    });
    return ok({ automationId });
  });
}

// ================================================================ enrollments

export type OwnerRef = { ownerId: number; name: string };

const HOLD_TEXT: Record<HoldCode, string> = {
  dnc: "Owner is do not contact",
  paused_staff: "Automations paused by staff",
  paused_deceased: "Owner is deceased",
  stopped_by_reply: "Owner replied",
  no_usable_email: "Owner has no usable email address",
  nothing_to_chase: "Nothing to chase at this client right now",
};

const BLOCKED_TO_HOLD: Record<BlockedReason, HoldCode | "merged"> = {
  dnc: "dnc", paused: "paused_staff", stopped_by_reply: "stopped_by_reply", no_usable_email: "no_usable_email", merged: "merged",
};

/** The Owner's standing at one Client: what they owe and what may be chased today. */
type Position = { inClient: boolean; balanceCents: number; chaseableCents: number };

async function positionOf(ownerId: number, clientId: number, today: string): Promise<Position> {
  const current = (await listOwnerships([ownerId])).filter((o) => o.endedAt === null && o.clientId === clientId);
  if (current.length === 0) return { inClient: false, balanceCents: 0, chaseableCents: 0 };
  const receivables = await listReceivablesOfUnits(current.map((o) => o.unitId));
  const coverage = await listCoverage(receivables.map((r) => r.id));
  const forBalance: BalanceReceivable[] = receivables.map((r) => {
    const unit = current.find((o) => o.unitId === r.unitId)!;
    return {
      id: r.id, clientId: r.clientId, unitId: r.unitId, outstandingCents: r.outstandingCents, dueDate: r.dueDate,
      disputed: r.disputed, unitSold: unit.isSold, unitArchived: unit.archived,
    };
  });
  return {
    inClient: true,
    balanceCents: clientBalances(forBalance).find((b) => b.clientId === clientId)?.balanceCents ?? 0,
    chaseableCents: chaseableBalance(forBalance, today, coverage),
  };
}

/** Why this owner's enrollment at this Client must wait (or end, for a merged owner), or null. */
function holdFor(owner: OwnerRecord, position: Position): HoldCode | "merged" | null {
  return holdReason(
    {
      email: owner.email, dnc: owner.dnc, automationPaused: owner.automationPaused, stoppedByReply: owner.stoppedByReplyAt !== null,
      mergedIntoOwnerId: owner.mergedIntoOwnerId, pausedReason: owner.automationPausedReason,
    },
    // No unit left at the Client means nothing to chase either.
    position.inClient ? position.chaseableCents : 0,
  );
}

// ---- enrollment states (every column that carries state is set, so nothing stale is left behind)

const cleared = {
  holdCode: null, holdDetail: null, heldSince: null, deferCode: null, failureReason: null, failedAt: null,
  endedAt: null, endReason: null,
} as const;

const runningState = (e: EnrollmentRecord, nextRunAt: Date, extra: Partial<EnrollmentState> = {}): EnrollmentState => ({
  ...stateOf(e), ...cleared, status: "running", nextRunAt, ...extra,
});

const movedState = (e: EnrollmentRecord, graph: Graph, toStepId: string, t: Date): EnrollmentState =>
  runningState(e, t, { currentStepId: toStepId, currentStepType: graph.steps[toStepId].type, enteredStepAt: t, waitUntil: null });

const heldState = (e: EnrollmentRecord, code: string, detail: string, t: Date): EnrollmentState => ({
  ...stateOf(e), ...cleared, status: "held", nextRunAt: null, holdCode: code, holdDetail: detail, heldSince: e.heldSince ?? t,
});

const failedState = (e: EnrollmentRecord, reason: string, t: Date): EnrollmentState => ({
  ...stateOf(e), ...cleared, status: "failed", nextRunAt: null, failureReason: reason, failedAt: t,
});

const endedState = (e: EnrollmentRecord, status: "completed" | "cancelled", reason: string, t: Date): EnrollmentState => ({
  ...stateOf(e), ...cleared, status, nextRunAt: null, waitUntil: null, endedAt: t, endReason: reason,
});

const holdWords = (code: string): string => HOLD_TEXT[code as HoldCode] ?? code;

async function noteHeld(tx: Tx, e: EnrollmentRecord, code: string, t: Date): Promise<void> {
  await appendTimeline({
    tx, ownerId: e.ownerId, type: "enrollment.held", at: t, refs: { enrollmentId: e.id }, summary: holdWords(code), payload: { code },
  });
}

// ---------------------------------------------------------------- joining

const SKIP_TEXT = {
  owner_not_found: "This owner does not exist.",
  merged: "This owner was merged into another; add that owner instead.",
  not_in_client: "This owner holds no current unit at this client.",
  already_enrolled: "Already in this automation for this client.",
} as const;
type SkipCode = keyof typeof SKIP_TEXT;
export type SkippedOwner = { ownerId: number; name: string | null; code: SkipCode; reason: string };

/** `blocked` are owners in `willJoin` who cannot be written to right now; they join but wait at the Send step. */
export type BlockedOwner = { ownerId: number; name: string; code: string; reason: string };
type EnrollmentPlan = { willJoin: OwnerRef[]; skipped: SkippedOwner[]; coOwnersAdded: OwnerRef[]; blocked: BlockedOwner[] };

/** Who would join: the owners asked for, plus (by default) everyone who holds a unit with them at the Client. */
async function planEnrollment(input: {
  automationId: number; clientId: number; ownerIds: number[]; includeCoOwners: boolean;
}): Promise<EnrollmentPlan> {
  const asked = [...new Set(input.ownerIds)];
  const candidates = new Map<number, { name: string | null; coOwner: boolean }>();
  const skipped: SkippedOwner[] = [];
  const skip = (ownerId: number, name: string | null, code: SkipCode) =>
    skipped.push({ ownerId, name, code, reason: SKIP_TEXT[code] });

  const check = async (ownerId: number): Promise<{ name: string; unitIds: number[] } | SkipCode> => {
    const owner = await getOwnerRecord(ownerId);
    if (!owner) return "owner_not_found";
    if (owner.mergedIntoOwnerId !== null) return "merged";
    const units = (await listOwnerships([ownerId])).filter((o) => o.endedAt === null && o.clientId === input.clientId);
    if (units.length === 0) return "not_in_client";
    return { name: owner.displayName, unitIds: units.map((u) => u.unitId) };
  };

  const unitIds = new Set<number>();
  for (const id of asked) {
    const verdict = await check(id);
    if (typeof verdict === "string") skip(id, null, verdict);
    else {
      candidates.set(id, { name: verdict.name, coOwner: false });
      verdict.unitIds.forEach((u) => unitIds.add(u));
    }
  }
  if (input.includeCoOwners && unitIds.size > 0) {
    for (const c of await listCoOwners([...unitIds])) {
      if (candidates.has(c.ownerId) || asked.includes(c.ownerId)) continue;
      const verdict = await check(c.ownerId);
      if (typeof verdict === "string") skip(c.ownerId, c.name, verdict);
      else candidates.set(c.ownerId, { name: verdict.name, coOwner: true });
    }
  }

  const open = await openEnrollmentOwnerIds(input.automationId, input.clientId);
  const willJoin: OwnerRef[] = [];
  const coOwnersAdded: OwnerRef[] = [];
  for (const [ownerId, c] of candidates) {
    if (open.has(ownerId)) {
      skip(ownerId, c.name, "already_enrolled");
      continue;
    }
    const ref = { ownerId, name: c.name ?? "" };
    willJoin.push(ref);
    if (c.coOwner) coOwnersAdded.push(ref);
  }
  const today = irishDate(await now());
  const blocked: BlockedOwner[] = [];
  for (const o of willJoin) {
    const owner = await getOwnerRecord(o.ownerId);
    const code = owner ? holdFor(owner, await positionOf(o.ownerId, input.clientId, today)) : null;
    if (code && code !== "merged") blocked.push({ ownerId: o.ownerId, name: o.name, code, reason: holdWords(code) });
  }
  return { willJoin, skipped, coOwnersAdded, blocked };
}


export async function previewEnrollment(input: {
  automationId: number; clientId: number; ownerIds: number[]; includeCoOwners?: boolean;
}): Promise<Result<EnrollmentPlan>> {
  const automation = await getAutomationRecord(input.automationId);
  if (!automation) return fail("not_found", `Automation ${input.automationId} does not exist.`);
  return ok(await planEnrollment({ ...input, includeCoOwners: input.includeCoOwners ?? true }));
}

/** Puts owners (and by default their co-owners at the Client) into a live automation, at its Start step. */
export async function enrollOwners(input: {
  automationId: number; clientId: number; ownerIds: number[]; includeCoOwners?: boolean;
}): Promise<Result<{ enrolled: OwnerRef[]; skipped: SkippedOwner[]; held: number }>> {
  const t = await now();
  const automation = await getAutomationRecord(input.automationId);
  if (!automation) return fail("not_found", `Automation ${input.automationId} does not exist.`);
  if (automation.status !== "live" || !automation.graph) return fail("not_live", "Owners can only join a live automation.");
  const graph = automation.graph;
  const startId = Object.keys(graph.steps).find((id) => graph.steps[id].type === "start");
  if (!startId) return fail("no_start", "This automation has no Start step.");

  const plan = await planEnrollment({ ...input, includeCoOwners: input.includeCoOwners ?? true });
  const today = irishDate(t);
  // Who must wait is worked out before the write, from the ledger as committed.
  const holds = new Map<number, HoldCode | "merged" | null>();
  for (const o of plan.willJoin) {
    const owner = await getOwnerRecord(o.ownerId);
    holds.set(o.ownerId, owner ? holdFor(owner, await positionOf(o.ownerId, input.clientId, today)) : "merged");
  }
  const groupId = randomUUID();
  return inTx(async (tx) => {
    const enrolled: OwnerRef[] = [];
    const skipped = [...plan.skipped];
    let held = 0;
    for (const o of plan.willJoin) {
      const locked = await lockOwner(tx, o.ownerId);
      if (!locked || locked.mergedIntoOwnerId !== null) continue;
      const id = await insertEnrollment(tx, {
        automationId: automation.id, ownerId: o.ownerId, clientId: input.clientId, stepId: startId, stepType: "start",
        joinGroupId: groupId, at: t,
      });
      if (id === null) {
        skipped.push({ ownerId: o.ownerId, name: o.name, code: "already_enrolled", reason: SKIP_TEXT.already_enrolled });
        continue;
      }
      enrolled.push(o);
      await appendTimeline({
        tx, ownerId: o.ownerId, type: "enrollment.started", at: t, refs: { enrollmentId: id }, summary: `Joined ${automation.name}`,
      });
      const hold = holds.get(o.ownerId);
      if (hold && hold !== "merged") {
        const e = (await lockEnrollment(tx, id))!;
        await saveEnrollment(tx, id, "running", heldState(e, hold, holdWords(hold), t));
        await noteHeld(tx, e, hold, t);
        held += 1;
      }
    }
    return ok({ enrolled, skipped, held });
  });
}

// ---------------------------------------------------------------- moving

export type ProcessResult = { status: EnrollmentRecord["status"]; steps: number };

const MAX_STEPS_PER_RUN = 50;
const SENDING_RECHECK_MS = 5 * 60_000;

/**
 * Takes a due enrollment as far as it can go at `t`: through Waits that are over, Branches and Sends, until it has to
 * wait (a Wait, the sending window, today's cap, a retry), is held, fails or ends. Each move is its own short
 * transaction that checks the enrollment is still where we saw it; the provider is never called inside one.
 */
export async function processEnrollment(input: { enrollmentId: number; t: Date }): Promise<Result<ProcessResult>> {
  const { t } = input;
  let steps = 0;
  for (;;) {
    const e = await getEnrollment(input.enrollmentId);
    if (!e) return fail("not_found", `Enrollment ${input.enrollmentId} does not exist.`);
    if (e.status !== "running" || e.nextRunAt === null || e.nextRunAt.getTime() > t.getTime()) return ok({ status: e.status, steps });
    if (steps >= MAX_STEPS_PER_RUN) return ok({ status: e.status, steps });
    steps += 1;

    const automation = await getAutomationRecord(e.automationId);
    const graph = automation?.graph;
    if (!automation || !graph) return fail("not_live", `Automation ${e.automationId} has no live graph.`);
    const owner = await getOwnerRecord(e.ownerId);
    if (!owner) return fail("owner_not_found", `Owner ${e.ownerId} does not exist.`);
    const position = await positionOf(e.ownerId, e.clientId, irishDate(t));

    const hold = holdFor(owner, position);
    if (hold) {
      await applyHold(e, hold, t);
      return ok({ status: hold === "merged" ? "cancelled" : "held", steps });
    }

    const facts: BranchFacts = {
      replied: await hasInboundSince(e.ownerId, e.startedAt),
      hasActiveCommitment: await hasActiveCommitment(e.ownerId, e.clientId),
      balanceCents: position.balanceCents,
    };
    const next = advance({ status: e.status, currentStepId: e.currentStepId, waitUntil: e.waitUntil }, graph, facts, t);
    const guarded = (fn: (tx: Tx, locked: EnrollmentRecord) => Promise<void>) => step(e, fn);

    switch (next.kind) {
      case "none":
        return ok({ status: e.status, steps });
      case "move":
        await guarded(async (tx, locked) => saveEnrollment(tx, e.id, "running", movedState(locked, graph, next.toStepId, t)));
        if (next.branch) {
          await log("info", "enrollment.branch", {
            enrollmentId: e.id, ownerId: e.ownerId, question: next.branch.question, answer: next.branch.answer, because: next.branch.because,
          });
        }
        continue;
      case "wait_until":
        await guarded(async (tx, locked) =>
          saveEnrollment(tx, e.id, "running", runningState(locked, next.until, { waitUntil: next.until })),
        );
        return ok({ status: "running", steps });
      case "complete":
        await guarded(async (tx, locked) => {
          await saveEnrollment(tx, e.id, "running", endedState(locked, "completed", "completed", t));
          await appendTimeline({ tx, ownerId: e.ownerId, type: "enrollment.completed", at: t, refs: { enrollmentId: e.id }, summary: `Finished ${automation.name}` });
        });
        return ok({ status: "completed", steps });
      case "fail":
        await guarded(async (tx, locked) => failIn(tx, locked, next.message, t));
        return ok({ status: "failed", steps });
      case "send": {
        const sent = await sendAutomationStep({ enrollmentId: e.id, stepId: next.stepId, t });
        if (!sent.ok) {
          if (sent.code !== "missing_values") return sent;
          await guarded(async (tx, locked) => failIn(tx, locked, sent.message, t));
          return ok({ status: "failed", steps });
        }
        const r = sent.value;
        if (r.outcome === "failed" || r.outcome === "blocked") {
          // The send path itself fails or holds the enrollment (a permanent error, or an owner who became uncontactable
          // while it was being sent); only when it has not, do it here.
          const after = await getEnrollment(e.id);
          if (after && after.status !== "running") return ok({ status: after.status, steps });
        }
        switch (r.outcome) {
          case "sent":
            await guarded(async (tx, locked) => saveEnrollment(tx, e.id, "running", movedState(locked, graph, next.nextStepId, t)));
            continue;
          case "sending":
            await guarded(async (tx, locked) =>
              saveEnrollment(tx, e.id, "running", runningState(locked, r.nextRetryAt ?? new Date(t.getTime() + SENDING_RECHECK_MS))),
            );
            return ok({ status: "running", steps });
          case "failed":
            await guarded(async (tx, locked) => failIn(tx, locked, "The email could not be sent. Retry it, or skip this step.", t));
            return ok({ status: "failed", steps });
          case "deferred_cap":
            await guarded(async (tx, locked) =>
              saveEnrollment(tx, e.id, "running", runningState(locked, nextDayWindowStart(t), { deferCode: "daily_cap" })),
            );
            return ok({ status: "running", steps });
          case "deferred_window":
            await guarded(async (tx, locked) =>
              saveEnrollment(tx, e.id, "running", runningState(locked, nextWindowStart(t), { deferCode: "outside_window" })),
            );
            return ok({ status: "running", steps });
          case "blocked": {
            const why = r.blockedReason ? BLOCKED_TO_HOLD[r.blockedReason] : "no_usable_email";
            await applyHold(e, why, t);
            return ok({ status: why === "merged" ? "cancelled" : "held", steps });
          }
        }
      }
    }
  }
}

/** One short transaction on an enrollment that must still be running at the step we looked at. */
async function step(seen: EnrollmentRecord, fn: (tx: Tx, locked: EnrollmentRecord) => Promise<void>): Promise<void> {
  await withTx(async (tx) => {
    const locked = await lockEnrollment(tx, seen.id);
    if (!locked || locked.status !== "running" || locked.currentStepId !== seen.currentStepId) {
      throw new ConflictError(`enrollment ${seen.id} moved while it was being processed`);
    }
    await fn(tx, locked);
  });
}

async function failIn(tx: Tx, e: EnrollmentRecord, reason: string, t: Date): Promise<void> {
  await saveEnrollment(tx, e.id, "running", failedState(e, reason, t));
  await appendTimeline({ tx, ownerId: e.ownerId, type: "enrollment.failed", at: t, refs: { enrollmentId: e.id }, summary: reason });
}

async function cancelIn(tx: Tx, e: EnrollmentRecord, reason: string, summary: string, t: Date): Promise<void> {
  await saveEnrollment(tx, e.id, e.status, endedState(e, "cancelled", reason, t));
  await appendTimeline({ tx, ownerId: e.ownerId, type: "enrollment.cancelled", at: t, refs: { enrollmentId: e.id }, summary });
}

/** A running enrollment that may not go on: held (with the reason), or cancelled when its owner was merged away. */
async function applyHold(e: EnrollmentRecord, hold: HoldCode | "merged", t: Date): Promise<void> {
  await step(e, async (tx, locked) => {
    if (hold === "merged") return cancelIn(tx, locked, "owner_merged", "Owner was merged into another", t);
    await saveEnrollment(tx, locked.id, "running", heldState(locked, hold, holdWords(hold), t));
    await noteHeld(tx, locked, hold, t);
  });
}

// ---------------------------------------------------------------- re-evaluating

/**
 * Looks again at every running or held enrollment of the owner after something about them changed (call it once the
 * change has committed). Running ones that may no longer go on are held; held ones that may go on are released.
 */
export async function reevaluateOwner(input: { ownerId: number }): Promise<{ held: number; released: number; cancelled: number }> {
  const t = await now();
  const owner = await getOwnerRecord(input.ownerId);
  const counts = { held: 0, released: 0, cancelled: 0 };
  if (!owner) return counts;
  const open = (await listEnrollmentsOfOwner(input.ownerId)).filter((e) => e.status === "running" || e.status === "held");
  if (open.length === 0) return counts;
  const verdicts = new Map<number, HoldCode | "merged" | null>();
  for (const e of open) verdicts.set(e.id, holdFor(owner, await positionOf(owner.id, e.clientId, irishDate(t))));
  await withTx(async (tx) => {
    for (const e of await lockOpenEnrollmentsForOwner(tx, input.ownerId)) {
      if (!verdicts.has(e.id)) continue;
      const hold = verdicts.get(e.id)!;
      if (hold === "merged") {
        await cancelIn(tx, e, "owner_merged", "Owner was merged into another", t);
        counts.cancelled += 1;
      } else if (hold && e.status === "running") {
        await saveEnrollment(tx, e.id, "running", heldState(e, hold, holdWords(hold), t));
        await noteHeld(tx, e, hold, t);
        counts.held += 1;
      } else if (hold && e.holdCode !== hold) {
        await saveEnrollment(tx, e.id, "held", heldState(e, hold, holdWords(hold), t));
      } else if (!hold && e.status === "held") {
        await saveEnrollment(tx, e.id, "held", runningState(e, t));
        await appendTimeline({
          tx, ownerId: e.ownerId, type: "enrollment.released", at: t, refs: { enrollmentId: e.id }, summary: "Back to running",
        });
        counts.released += 1;
      }
    }
  });
  return counts;
}

// ---------------------------------------------------------------- staff actions on one enrollment

/** Failed -> running again, at the step that failed (a failed email is sent again with the same key). */
export async function retryEnrollment(input: { enrollmentId: number }): Promise<Result<null>> {
  const t = await now();
  return inTx(async (tx) => {
    const e = await lockEnrollment(tx, input.enrollmentId);
    if (!e) return fail("not_found", `Enrollment ${input.enrollmentId} does not exist.`);
    if (e.status !== "failed") return fail("not_failed", "Only a failed enrollment can be retried.");
    await saveEnrollment(tx, e.id, "failed", runningState(e, t));
    return ok(null);
  });
}

/** Failed -> running at the step after the one that failed. */
export async function skipFailedStep(input: { enrollmentId: number }): Promise<Result<null>> {
  const t = await now();
  const seen = await getEnrollment(input.enrollmentId);
  if (!seen) return fail("not_found", `Enrollment ${input.enrollmentId} does not exist.`);
  const graph = (await getAutomationRecord(seen.automationId))?.graph;
  const to = graph?.edges[seen.currentStepId]?.next;
  if (!graph || !to || !graph.steps[to]) return fail("cannot_skip", "This step has no step after it to skip to.");
  return inTx(async (tx) => {
    const e = await lockEnrollment(tx, input.enrollmentId);
    if (!e || e.status !== "failed" || e.currentStepId !== seen.currentStepId) return fail("not_failed", "Only a failed enrollment can skip a step.");
    await saveEnrollment(tx, e.id, "failed", movedState(e, graph, to, t));
    return ok(null);
  });
}

export async function cancelEnrollment(input: { enrollmentId: number }): Promise<Result<null>> {
  const t = await now();
  return inTx(async (tx) => {
    const e = await lockEnrollment(tx, input.enrollmentId);
    if (!e) return fail("not_found", `Enrollment ${input.enrollmentId} does not exist.`);
    if (e.status === "completed" || e.status === "cancelled") return fail("already_ended", "This enrollment has already ended.");
    await cancelIn(tx, e, "cancelled_by_staff", "Taken out of the automation by staff", t);
    return ok(null);
  });
}

export async function listEnrollmentsForOwner(input: { ownerId: number }) {
  return listEnrollmentsOfOwner(input.ownerId);
}

// ---------------------------------------------------------------- for the scheduler

/** Running enrollments whose time has come, oldest first. */
export async function dueEnrollmentIds(input: { t: Date; limit: number }): Promise<number[]> {
  return withTx((tx) => claimDueEnrollments(tx, input.t, input.limit));
}

export async function ownersWithOpenEnrollments(): Promise<number[]> {
  return ownerIdsWithOpenEnrollments();
}
