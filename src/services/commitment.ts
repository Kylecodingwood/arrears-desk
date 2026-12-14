// Commitments: record a promise to pay, mark instalments paid, cancel, and the
// sweep that finds missed instalments. Each function reads `now()` once and
// runs at most one write transaction per commitment. Marking an instalment
// paid changes only the instalment: a Receivable's Paid comes from the
// accounts file alone.
import {
  activeCommitmentId, activelyCovered, getCommitment, insertCommitment, insertCoverage, insertInstalments, listByOwner,
  listCoveredReceivables, listDueForMissed, listInstalments, listInstalmentsOf, lockCommitment, lockReceivablesForPlan,
  setCommitmentStatus, setInstalmentStatus, unitIdsOfCommitment,
  type CommitmentRecord, type InstalmentRecord,
} from "@/db/commitment";
import { listCoOwners, listOwnerships, listReceivablesOfUnits } from "@/db/ledger";
import { getOwnerRecord } from "@/db/owners";
import { withTx, type Tx } from "@/db/tx";
import { awaitingFileConfirmation } from "@/domain/balance";
import {
  addDays, allPaid, GRACE_DAYS, missedInstalments, nextStatus, overCommitted, validatePlan,
  type CommitmentKind, type CommitmentStatus, type PlanError, type PlanInput, type PlanReceivable,
} from "@/domain/commitment";
import { formatCents } from "@/domain/money";
import { now } from "@/lib/clock";
import { irishDate } from "@/lib/irish-time";
import { log } from "@/lib/log";
import { fail, ok, type Result } from "@/lib/result";
import { reevaluateOwner } from "@/services/automation";
import { sendCommitmentConfirmation, type ConfirmationResult } from "@/services/messaging";
import { appendTimeline } from "@/services/timeline";

export type CommitmentRequest = {
  ownerId: number;
  clientId: number;
  receivableIds: number[];
  kind: CommitmentKind;
  instalments: Array<{ dueDate: string; amountCents: number }>;
};

const planFailure = (errors: PlanError[]) => fail("plan_invalid", errors.map((e) => e.message).join(" "), errors);

const constraintOf = (error: unknown): string | undefined => (error as { constraint?: string } | null)?.constraint;

/** Runs a write; a clash with another commitment (a unique index) becomes a refusal. */
async function guarded<T>(fn: () => Promise<Result<T>>, onClash: (constraint: string) => Result<T> | null): Promise<Result<T>> {
  try {
    return await fn();
  } catch (error) {
    const constraint = constraintOf(error);
    const refusal = constraint ? onClash(constraint) : null;
    if (refusal) return refusal;
    throw error;
  }
}

/** The Owners whose enrollments depend on this commitment: who recorded it and whoever shares the Units. */
async function ownersAround(commitment: CommitmentRecord): Promise<number[]> {
  const coOwners = await listCoOwners(await unitIdsOfCommitment(commitment.id));
  return [...new Set([commitment.ownerId, ...coOwners.map((c) => c.ownerId)])];
}

/** Call once the change has committed: automations look again at who may be chased. */
async function reevaluateAll(ownerIds: number[]): Promise<void> {
  for (const ownerId of ownerIds) {
    try {
      await reevaluateOwner({ ownerId });
    } catch (error) {
      await log("error", "commitment.reevaluate_failed", { ownerId, error: (error as Error).message });
    }
  }
}

// ---------------------------------------------------------------- recording

type PlanContext = { receivables: PlanReceivable[]; outstandingCents: number };

/** The Receivables a plan would cover, as the rules see them, or the reason one cannot be used. */
async function planContext(tx: Tx, input: CommitmentRequest): Promise<Result<PlanContext>> {
  if (input.receivableIds.length === 0) return planFailure([{ code: "no_receivables", message: "Choose at least one receivable to cover." }]);
  const ids = [...new Set(input.receivableIds)];
  const found = await lockReceivablesForPlan(tx, ids);
  if (found.length !== ids.length) return fail("receivable_not_found", "One of the receivables no longer exists.");
  // The Owner's own Units at this Client: a commitment only covers what they hold.
  const held = new Set(
    (await listOwnerships([input.ownerId])).filter((o) => o.endedAt === null && o.clientId === input.clientId && !o.archived).map((o) => o.unitId),
  );
  const foreign = found.find((r) => r.clientId === input.clientId && !held.has(r.unitId));
  if (foreign) return fail("receivable_not_owners", "One of the receivables belongs to a unit this owner does not hold.", { receivableId: foreign.id });
  const covered = new Set(await activelyCovered(tx, ids));
  const receivables = found.map((r): PlanReceivable => ({
    id: r.id, clientId: r.clientId, outstandingCents: r.outstandingCents, disputed: r.disputed, coveredByActive: covered.has(r.id),
  }));
  return ok({ receivables, outstandingCents: found.reduce((sum, r) => sum + Math.max(r.outstandingCents, 0), 0) });
}

const planOf = (input: CommitmentRequest): PlanInput => ({ clientId: input.clientId, kind: input.kind, instalments: input.instalments });

/** Checks a plan without recording it. */
export async function previewCommitment(
  input: CommitmentRequest,
): Promise<Result<{ totalCents: number; outstandingCents: number; instalments: number }>> {
  const t = await now();
  const owner = await getOwnerRecord(input.ownerId);
  if (!owner) return fail("owner_not_found", `Owner ${input.ownerId} does not exist`);
  return withTx(async (tx) => {
    const context = await planContext(tx, input);
    if (!context.ok) return context;
    const errors = validatePlan(planOf(input), context.value.receivables, t);
    if (errors.length > 0) return planFailure(errors);
    return ok({
      totalCents: input.instalments.reduce((sum, i) => sum + i.amountCents, 0),
      outstandingCents: context.value.outstandingCents,
      instalments: input.instalments.length,
    });
  });
}

/**
 * Rules 11 to 13 and 16. The commitment, what it covers and its instalments are written together; the
 * confirmation emails go out after the commitment is safely stored, so a failed email never undoes it.
 */
export async function recordCommitment(
  input: CommitmentRequest,
): Promise<Result<{ commitmentId: number; confirmation: ConfirmationResult }>> {
  const t = await now();
  const owner = await getOwnerRecord(input.ownerId);
  if (!owner) return fail("owner_not_found", `Owner ${input.ownerId} does not exist`);
  if (owner.mergedIntoOwnerId !== null) return fail("owner_merged", "This owner was merged into another; record it there.", { redirectTo: owner.mergedIntoOwnerId });

  const recorded = await guarded<number>(
    () =>
      withTx(async (tx) => {
        const context = await planContext(tx, input);
        if (!context.ok) return context;
        const errors = validatePlan(planOf(input), context.value.receivables, t);
        if (errors.length > 0) {
          const covered = errors.find((e) => e.code === "already_covered");
          return covered ? fail("receivable_already_committed", covered.message, errors) : planFailure(errors);
        }
        const totalCents = input.instalments.reduce((sum, i) => sum + i.amountCents, 0);
        const commitmentId = await insertCommitment(tx, { ownerId: input.ownerId, clientId: input.clientId, kind: input.kind, totalCents, at: t });
        await insertCoverage(
          tx, commitmentId, input.clientId,
          context.value.receivables.map((r) => ({ receivableId: r.id, outstandingCents: r.outstandingCents })),
        );
        await insertInstalments(tx, commitmentId, input.instalments);
        await appendTimeline({
          tx, ownerId: input.ownerId, type: "commitment.recorded", at: t, refs: { commitmentId },
          summary: `${input.kind === "single" ? "One payment" : `${input.instalments.length} instalments`} totalling ${formatCents(totalCents)}`,
          payload: { kind: input.kind, totalCents, instalments: input.instalments, receivableIds: input.receivableIds },
        });
        return ok(commitmentId);
      }),
    (constraint) =>
      constraint === "commitment_one_active_per_client_uq"
        ? fail("commitment_active_exists", "This owner already has an active commitment at this client.")
        : constraint === "commitment_receivable_one_active_uq"
          ? fail("receivable_already_committed", "One of the receivables is already covered by an active commitment.")
          : null,
  );
  if (!recorded.ok) {
    if (recorded.code === "commitment_active_exists") {
      const existing = await activeCommitmentId(input.ownerId, input.clientId);
      return fail(recorded.code, recorded.message, { commitmentId: existing });
    }
    return recorded;
  }
  const commitmentId = recorded.value;
  const commitment = (await getCommitment(commitmentId))!;
  await reevaluateAll(await ownersAround(commitment));

  let confirmation: ConfirmationResult = { perOwner: [] };
  try {
    const sent = await sendCommitmentConfirmation({ commitmentId, t });
    if (sent.ok) confirmation = sent.value;
    else await log("warn", "commitment.confirmation_failed", { commitmentId, code: sent.code });
  } catch (error) {
    await log("error", "commitment.confirmation_failed", { commitmentId, error: (error as Error).message });
  }
  return ok({ commitmentId, confirmation });
}

// ---------------------------------------------------------------- instalments

/** Staff mark one instalment paid (a missed one too). Only the instalment changes; all paid completes an active commitment. */
export async function markInstalmentPaid(input: { commitmentId: number; seq: number }): Promise<Result<{ commitmentStatus: CommitmentStatus }>> {
  const t = await now();
  return withTx(async (tx) => {
    const commitment = await lockCommitment(tx, input.commitmentId);
    if (!commitment) return fail("commitment_not_found", `Commitment ${input.commitmentId} does not exist`);
    if (commitment.status === "cancelled") return fail("commitment_cancelled", "This commitment was cancelled.");
    const changed = await setInstalmentStatus(tx, { commitmentId: commitment.id, seq: input.seq }, ["due", "missed"], "paid", { paidAt: t });
    if (!changed) return fail("not_due_or_missed", "This instalment is not waiting for payment (it may already be marked paid).");
    await appendTimeline({
      tx, ownerId: commitment.ownerId, type: "instalment.paid", at: t, refs: { commitmentId: commitment.id },
      summary: `Instalment ${input.seq} marked paid`, payload: { seq: input.seq },
    });
    let status: CommitmentStatus = commitment.status;
    if (allPaid(await listInstalments(tx, commitment.id))) {
      const next = nextStatus(status, "all_paid");
      if (next !== status && (await setCommitmentStatus(tx, commitment.id, status, next, { endedAt: t }))) {
        status = next;
        await appendTimeline({
          tx, ownerId: commitment.ownerId, type: "commitment.completed", at: t, refs: { commitmentId: commitment.id },
          summary: "All instalments paid", payload: {},
        });
      }
    }
    return ok({ commitmentStatus: status });
  });
}

/** Staff take back a paid mark made by mistake. A completed commitment becomes active again; a broken one stays broken. */
export async function undoInstalmentPaid(input: { commitmentId: number; seq: number }): Promise<Result<{ commitmentStatus: CommitmentStatus }>> {
  const t = await now();
  const result = await guarded<{ commitmentStatus: CommitmentStatus; ownerId: number }>(
    () =>
      withTx(async (tx) => {
        const commitment = await lockCommitment(tx, input.commitmentId);
        if (!commitment) return fail("commitment_not_found", `Commitment ${input.commitmentId} does not exist`);
        if (commitment.status === "cancelled") return fail("commitment_cancelled", "This commitment was cancelled.");
        const instalment = (await listInstalments(tx, commitment.id)).find((i) => i.seq === input.seq);
        if (!instalment || instalment.status !== "paid") return fail("not_paid", "This instalment is not marked paid.");
        const back = instalment.missedAt !== null ? "missed" : "due";
        if (!(await setInstalmentStatus(tx, { commitmentId: commitment.id, seq: input.seq }, ["paid"], back, { paidAt: null }))) {
          return fail("not_paid", "This instalment is not marked paid.");
        }
        await appendTimeline({
          tx, ownerId: commitment.ownerId, type: "instalment.paid_undone", at: t, refs: { commitmentId: commitment.id },
          summary: `Instalment ${input.seq} paid mark undone`, payload: { seq: input.seq },
        });
        let status: CommitmentStatus = commitment.status;
        const next = nextStatus(status, "paid_undone");
        if (next !== status && (await setCommitmentStatus(tx, commitment.id, status, next, { endedAt: null }))) status = next;
        return ok({ commitmentStatus: status, ownerId: commitment.ownerId });
      }),
    (constraint) =>
      constraint === "commitment_one_active_per_client_uq"
        ? fail("commitment_active_exists", "Another commitment is active for this owner at this client, so this one cannot become active again.")
        : constraint === "commitment_receivable_one_active_uq"
          ? fail("receivable_already_committed", "Another active commitment now covers one of these receivables.")
          : null,
  );
  if (!result.ok) return result;
  if (result.value.commitmentStatus === "active") await reevaluateAll([result.value.ownerId]);
  return ok({ commitmentStatus: result.value.commitmentStatus });
}

/** Staff cancel an active commitment; what it covered can be chased again. */
export async function cancelCommitment(input: { commitmentId: number; reason: string }): Promise<Result<{ status: "cancelled" }>> {
  const t = await now();
  const reason = input.reason.trim();
  if (reason === "") return fail("reason_required", "Say why the commitment is cancelled.");
  const cancelled = await withTx<Result<null>>(async (tx) => {
    const commitment = await lockCommitment(tx, input.commitmentId);
    if (!commitment) return fail("commitment_not_found", `Commitment ${input.commitmentId} does not exist`);
    if (nextStatus(commitment.status, "cancel") !== "cancelled" || !(await setCommitmentStatus(tx, commitment.id, "active", "cancelled", { endedAt: t, cancelReason: reason }))) {
      return fail("not_active", "Only an active commitment can be cancelled.");
    }
    await appendTimeline({
      tx, ownerId: commitment.ownerId, type: "commitment.cancelled", at: t, refs: { commitmentId: commitment.id },
      summary: reason, payload: { reason },
    });
    return ok(null);
  });
  if (!cancelled.ok) return cancelled;
  const commitment = await getCommitment(input.commitmentId);
  if (commitment) await reevaluateAll(await ownersAround(commitment));
  return ok({ status: "cancelled" });
}

// ---------------------------------------------------------------- the sweep

/**
 * Rule 15 (called on each tick): an unpaid instalment more than 3 days past its date becomes missed, and its
 * commitment becomes broken. One transaction per commitment; one that is busy is left for the next tick.
 */
export async function sweepMissed(input: { t: Date; limit: number }): Promise<{ missed: number; broken: number }> {
  const { t } = input;
  const counts = { missed: 0, broken: 0 };
  const ids = await listDueForMissed(addDays(irishDate(t), -GRACE_DAYS), input.limit);
  for (const id of ids) {
    const brokeIt = await withTx<{ ownerId: number; missed: number } | null>(async (tx) => {
      const commitment = await lockCommitment(tx, id, { skipLocked: true });
      if (!commitment || commitment.status !== "active") return null;
      const late = missedInstalments(await listInstalments(tx, id), t);
      if (late.length === 0) return null;
      for (const instalment of late) {
        if (!(await setInstalmentStatus(tx, { commitmentId: id, seq: instalment.seq }, ["due"], "missed", { paidAt: null, missedAt: t }))) continue;
        await appendTimeline({
          tx, ownerId: commitment.ownerId, type: "instalment.missed", at: t, refs: { commitmentId: id },
          summary: `Instalment ${instalment.seq} was due on ${instalment.dueDate} and is unpaid`, payload: { seq: instalment.seq, dueDate: instalment.dueDate },
        });
      }
      const next = nextStatus(commitment.status, "missed");
      if (!(await setCommitmentStatus(tx, id, "active", next, { endedAt: t }))) return null;
      await appendTimeline({
        tx, ownerId: commitment.ownerId, type: "commitment.broken", at: t, refs: { commitmentId: id },
        summary: "An instalment was not paid within 3 days of its date", payload: { missedSeqs: late.map((i) => i.seq) },
      });
      return { ownerId: commitment.ownerId, missed: late.length };
    });
    if (!brokeIt) continue;
    counts.missed += brokeIt.missed;
    counts.broken += 1;
    const commitment = await getCommitment(id);
    if (commitment) await reevaluateAll(await ownersAround(commitment));
  }
  if (counts.broken > 0) await log("info", "commitment.swept", { ...counts, at: t.toISOString() });
  return counts;
}

// ---------------------------------------------------------------- reading

export type InstalmentView = InstalmentRecord & { canMarkPaid: boolean; canUndo: boolean };

export type CommitmentView = CommitmentRecord & {
  clientName: string;
  instalments: InstalmentView[];
  receivables: Array<{ receivableId: number; demandRef: string; awaitingFileConfirmation: boolean }>;
  /** Active only: the promise is now more than what is outstanding on what it covers. */
  overCommitted: boolean;
  currentOutstandingCents: number;
};

/** The Owner's commitments, newest first. */
export async function listCommitments(input: { ownerId: number; clientNames: Map<number, string> }): Promise<CommitmentView[]> {
  const commitments = await listByOwner(input.ownerId);
  if (commitments.length === 0) return [];
  const ids = commitments.map((c) => c.id);
  const instalments = await listInstalmentsOf(ids);
  const covered = await listCoveredReceivables(ids);
  return commitments.map((c) => {
    const own = covered.filter((r) => r.commitmentId === c.id);
    const open = c.status !== "cancelled";
    const currentOutstandingCents = own.reduce((sum, r) => sum + r.outstandingNowCents, 0);
    return {
      ...c,
      clientName: input.clientNames.get(c.clientId) ?? `Client ${c.clientId}`,
      instalments: instalments.filter((i) => i.commitmentId === c.id).map((i) => ({
        ...i, canMarkPaid: open && (i.status === "due" || i.status === "missed"), canUndo: open && i.status === "paid",
      })),
      receivables: own.map((r) => ({
        receivableId: r.receivableId, demandRef: r.demandRef,
        awaitingFileConfirmation: awaitingFileConfirmation(
          { receivableId: r.receivableId, commitmentStatus: c.status, outstandingAtRecordCents: r.outstandingAtRecordCents }, r.outstandingNowCents,
        ),
      })),
      overCommitted: c.status === "active" && overCommitted(c.totalCents, currentOutstandingCents),
      currentOutstandingCents,
    };
  });
}
