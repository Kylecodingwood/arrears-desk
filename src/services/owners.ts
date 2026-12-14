// Owners: the list, the Owner page, and the staff changes made from them
// (contact details, dispute, do not contact, pausing automations). Each
// function reads `now()` once and runs at most one write transaction.
import {
  currentOwnerIdsOfUnit, listCoOwners, listCoverage, listOwnerships, listReceivablesOfUnits, lockReceivable,
  setReceivableDisputedByStaff, type OwnershipRow, type ReceivableRecord, type UnitReceivableRow,
} from "@/db/ledger";
import {
  clearOwnerAutomationStops, countHeldEnrollments, findCurrentOverride, getOwnerRecord, holdRunningEnrollments,
  listOwnerRecords, listOwnerSignals, lockOwner, pauseOwnerAutomations, saveOverride, setOwnerDncByStaff,
  updateOwnerContact, type OwnerRecord, type OwnerSignals,
} from "@/db/owners";
import { ConflictError, withTx, type Tx } from "@/db/tx";
import {
  archivedAmounts, awaitingFileConfirmation, chaseableBalance, clientBalances, dueStatus, sortKeyForOwner,
  type BalanceReceivable, type ClientBalance, type Coverage, type DueStatus,
} from "@/domain/balance";
import { applyStaffEdit, contactKey, parseContactInput, type ContactField, type ContactValue } from "@/domain/overrides";
import { irishDate } from "@/lib/irish-time";
import { now } from "@/lib/clock";
import { fail, ok, type Result } from "@/lib/result";
import { listEnrollmentsOfOwner, type OwnerEnrollmentRow } from "@/db/automation";
import { reevaluateOwner } from "@/services/automation";
import { listCommitments, type CommitmentView } from "@/services/commitment";
import { appendTimeline, listTimelineForOwner, type TimelineEntry } from "@/services/timeline";

/** Runs `fn` in one transaction; a lost race on a state update becomes a refusal. */
async function inTx<T>(fn: (tx: Tx) => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await withTx(fn);
  } catch (error) {
    if (error instanceof ConflictError) return fail("conflict", "This was changed by someone else. Reload and try again.");
    throw error;
  }
}

// ---------------------------------------------------------------- badges

export type BadgeKind =
  | "dnc" | "deceased" | "disputed" | "commitment_broken" | "in_automation" | "automation_paused"
  | "commitment_active" | "sold_unit" | "no_usable_email" | "automation_held";

export type Badge = { kind: BadgeKind; label: string; detail?: string };

type BadgeInput = {
  owner: OwnerRecord;
  signals: OwnerSignals | undefined;
  /** Receivables on the Owner's current Units. */
  receivables: BalanceReceivable[];
  hasSoldUnit: boolean;
};

/** Badges in the order staff need to see them. */
function badgesFor(i: BadgeInput): Badge[] {
  const { owner, signals } = i;
  const badges: Badge[] = [];
  if (owner.dnc) {
    badges.push({
      kind: "dnc", label: "Do not contact",
      detail: owner.dncSource === "note" ? (owner.dncNote ?? undefined) : (owner.dncReason ?? undefined),
    });
  }
  if (owner.deceased) badges.push({ kind: "deceased", label: "Deceased", detail: "Contact the executor" });
  if (i.receivables.some((r) => r.disputed)) badges.push({ kind: "disputed", label: "Disputed" });
  const active = new Set(signals?.activeCommitmentClientIds ?? []);
  if ((signals?.brokenCommitmentClientIds ?? []).some((c) => !active.has(c))) {
    badges.push({ kind: "commitment_broken", label: "Commitment broken" });
  }
  if (signals?.inAutomation) badges.push({ kind: "in_automation", label: "In an automation" });
  if (signals?.heldEnrollment) {
    badges.push({ kind: "automation_held", label: "Automation held", detail: signals.heldDetails.join("; ") || undefined });
  }
  if (owner.automationPaused) {
    badges.push({
      kind: "automation_paused", label: "Automation paused",
      detail: owner.automationPausedReason === "deceased" ? "Owner is deceased" : "Paused by staff",
    });
  } else if (owner.stoppedByReplyAt) {
    badges.push({ kind: "automation_paused", label: "Automation paused", detail: "Owner replied" });
  }
  if (active.size > 0) badges.push({ kind: "commitment_active", label: "Commitment active" });
  if (i.hasSoldUnit) badges.push({ kind: "sold_unit", label: "Sold unit" });
  if (owner.emailStatus !== "valid") badges.push({ kind: "no_usable_email", label: "No usable email" });
  return badges;
}

const toBalanceReceivable = (r: UnitReceivableRow, u: OwnershipRow): BalanceReceivable => ({
  id: r.id, clientId: r.clientId, unitId: r.unitId, outstandingCents: r.outstandingCents, dueDate: r.dueDate,
  disputed: r.disputed, unitSold: u.isSold, unitArchived: u.archived,
});

// ---------------------------------------------------------------- list

export type OwnerFilter = "dnc" | "disputed" | "held" | "broken";

export type OwnerRow = {
  ownerId: number;
  name: string;
  badges: Badge[];
  email: string | null;
  phone: string | null;
  units: Array<{ unitId: number; unitRef: string; developmentName: string; clientId: number; clientName: string }>;
  /** One balance per Client, never added together. */
  balances: Array<ClientBalance & { clientName: string }>;
  /** Positive Client balances added up; what the list sorts by. */
  sortBalanceCents: number;
  /** When the Owner last wrote to us (our own emails do not count). */
  lastReplyAt: Date | null;
};

const plain = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Current relationships only, one row per Owner and Unit. */
function currentOnly(rows: OwnershipRow[]): OwnershipRow[] {
  return rows.filter((r) => r.endedAt === null);
}

export async function listOwners(input: {
  search?: string;
  clientId?: number;
  sort: "balance" | "name" | "last_reply";
  filter?: OwnerFilter[];
}): Promise<Result<OwnerRow[]>> {
  const owners = await listOwnerRecords();
  const ownerships = currentOnly(await listOwnerships(owners.map((o) => o.id)));
  const receivables = await listReceivablesOfUnits([...new Set(ownerships.map((o) => o.unitId))]);
  const signals = await listOwnerSignals();

  const rows: OwnerRow[] = owners.map((owner) => {
    const units = ownerships.filter((o) => o.ownerId === owner.id);
    const balanceReceivables = units.flatMap((u) =>
      receivables.filter((r) => r.unitId === u.unitId).map((r) => toBalanceReceivable(r, u)),
    );
    const balances = clientBalances(balanceReceivables).map((b) => ({
      ...b, clientName: units.find((u) => u.clientId === b.clientId)?.clientName ?? "",
    }));
    return {
      ownerId: owner.id,
      name: owner.displayName,
      badges: badgesFor({ owner, signals: signals.get(owner.id), receivables: balanceReceivables, hasSoldUnit: units.some((u) => u.isSold) }),
      email: owner.email,
      phone: owner.phone,
      units: units.map((u) => ({ unitId: u.unitId, unitRef: u.unitRef, developmentName: u.developmentName, clientId: u.clientId, clientName: u.clientName })),
      balances,
      sortBalanceCents: sortKeyForOwner(balances),
      lastReplyAt: signals.get(owner.id)?.lastReplyAt ?? null,
    };
  });

  const clientOf = (row: OwnerRow) => ownerships.filter((o) => o.ownerId === row.ownerId).map((o) => o.clientId);
  const term = input.search ? plain(input.search.trim()) : "";
  const wanted = input.filter ?? [];
  const hasBadge = (r: OwnerRow, k: BadgeKind) => r.badges.some((b) => b.kind === k);
  const matches = (r: OwnerRow): boolean => {
    if (input.clientId !== undefined && !clientOf(r).includes(input.clientId)) return false;
    if (term !== "") {
      const hay = [r.name, r.email ?? "", r.phone ?? "", ...r.units.flatMap((u) => [u.unitRef, u.developmentName])].map(plain);
      if (!hay.some((h) => h.includes(term))) return false;
    }
    return wanted.every((f) =>
      f === "dnc" ? hasBadge(r, "dnc")
      : f === "disputed" ? hasBadge(r, "disputed")
      : f === "broken" ? hasBadge(r, "commitment_broken")
      : signals.get(r.ownerId)?.heldEnrollment === true,
    );
  };

  const byName = (a: OwnerRow, b: OwnerRow) => a.name.localeCompare(b.name) || a.ownerId - b.ownerId;
  const sorted = rows.filter(matches).sort((a, b) => {
    if (input.sort === "balance") return b.sortBalanceCents - a.sortBalanceCents || byName(a, b);
    if (input.sort === "last_reply") {
      if (a.lastReplyAt === null || b.lastReplyAt === null) {
        if (a.lastReplyAt === b.lastReplyAt) return byName(a, b);
        return a.lastReplyAt === null ? 1 : -1;
      }
      return b.lastReplyAt.getTime() - a.lastReplyAt.getTime() || byName(a, b);
    }
    return byName(a, b);
  });
  return ok(sorted);
}

// ---------------------------------------------------------------- Owner page

export type ReceivableView = {
  id: number;
  demandRef: string;
  demandType: string;
  period: string | null;
  dueDate: string;
  amountCents: number;
  paidCents: number;
  outstandingCents: number;
  due: DueStatus;
  disputed: boolean;
  disputedSource: "note" | "staff" | null;
  /** The note from the file, or the reason staff gave. */
  disputedText: string | null;
  /** Active commitment holding off chasing. */
  coveredByCommitmentId: number | null;
  /** A completed commitment covers it and the file has not shown a payment yet. */
  awaitingFileConfirmation: boolean;
};

export type UnitView = {
  unitId: number;
  unitRef: string;
  block: string | null;
  developmentName: string;
  isSold: boolean;
  soldNote: string | null;
  endedAt: Date | null;
  coOwners: Array<{ ownerId: number; name: string }>;
  receivables: ReceivableView[];
};

export type ClientSection = {
  clientId: number;
  clientName: string;
  /** Not archived, current Units; may be negative. */
  balanceCents: number;
  /** What the Owner can be chased for today. */
  chaseableCents: number;
  /** On archived Units, shown apart. */
  archivedCents: number;
  units: UnitView[];
  archivedUnits: UnitView[];
};

export type OwnerPage = {
  owner: OwnerRecord;
  badges: Badge[];
  clients: ClientSection[];
  /** Units the Owner no longer holds; their Receivables are not in any balance. */
  endedUnits: Array<UnitView & { clientName: string }>;
  commitments: CommitmentView[];
  enrollments: OwnerEnrollmentRow[];
  conversations: unknown[];
  timeline: TimelineEntry[];
};

export async function getOwnerPage(input: { ownerId: number }): Promise<Result<OwnerPage | { redirectTo: number }>> {
  const t = await now();
  const today = irishDate(t);
  const owner = await getOwnerRecord(input.ownerId);
  if (!owner) return fail("owner_not_found", `Owner ${input.ownerId} does not exist`);
  if (owner.mergedIntoOwnerId !== null) return ok({ redirectTo: owner.mergedIntoOwnerId });

  const ownerships = await listOwnerships([owner.id]);
  // One entry per Unit: the current relationship if there is one, otherwise the latest ended one.
  const byUnit = new Map<number, OwnershipRow>();
  for (const o of ownerships) {
    const seen = byUnit.get(o.unitId);
    if (!seen || seen.endedAt !== null) byUnit.set(o.unitId, o);
  }
  const shown = [...byUnit.values()];
  const unitIds = shown.map((o) => o.unitId);
  const receivables = await listReceivablesOfUnits(unitIds);
  const coverage = await listCoverage(receivables.map((r) => r.id));
  const coOwners = (await listCoOwners(unitIds)).filter((c) => c.ownerId !== owner.id);

  const viewOf = (u: OwnershipRow): UnitView => ({
    unitId: u.unitId, unitRef: u.unitRef, block: u.block, developmentName: u.developmentName, isSold: u.isSold,
    soldNote: u.soldNote, endedAt: u.endedAt,
    coOwners: coOwners.filter((c) => c.unitId === u.unitId).map((c) => ({ ownerId: c.ownerId, name: c.name })),
    receivables: receivables.filter((r) => r.unitId === u.unitId).map((r): ReceivableView => {
      const covers = coverage.filter((c) => c.receivableId === r.id);
      return {
        id: r.id, demandRef: r.demandRef, demandType: r.demandType, period: r.period, dueDate: r.dueDate,
        amountCents: r.amountCents, paidCents: r.paidCents, outstandingCents: r.outstandingCents,
        due: dueStatus(r.outstandingCents, r.dueDate, today),
        disputed: r.disputed, disputedSource: r.disputedSource,
        disputedText: r.disputedSource === "note" ? r.disputedNote : r.disputedReason,
        coveredByCommitmentId: covers.find((c) => c.commitmentStatus === "active")?.commitmentId ?? null,
        awaitingFileConfirmation: covers.some((c) => awaitingFileConfirmation(c, r.outstandingCents)),
      };
    }),
  });

  const current = shown.filter((o) => o.endedAt === null);
  const balanceReceivables = current.flatMap((u) => receivables.filter((r) => r.unitId === u.unitId).map((r) => toBalanceReceivable(r, u)));
  const balances = clientBalances(balanceReceivables);
  const archived = archivedAmounts(balanceReceivables);
  const clientIds = [...new Set(current.map((u) => u.clientId))].sort((a, b) => a - b);
  const clients: ClientSection[] = clientIds.map((clientId) => {
    const units = current.filter((u) => u.clientId === clientId);
    const own = balanceReceivables.filter((r) => r.clientId === clientId);
    return {
      clientId,
      clientName: units[0].clientName,
      balanceCents: balances.find((b) => b.clientId === clientId)?.balanceCents ?? 0,
      chaseableCents: chaseableBalance(own, today, coverage),
      archivedCents: archived.find((b) => b.clientId === clientId)?.balanceCents ?? 0,
      units: units.filter((u) => !u.archived).map(viewOf),
      archivedUnits: units.filter((u) => u.archived).map(viewOf),
    };
  });

  const signals = (await listOwnerSignals()).get(owner.id);
  return ok({
    owner,
    badges: badgesFor({ owner, signals, receivables: balanceReceivables, hasSoldUnit: current.some((u) => u.isSold) }),
    clients,
    endedUnits: shown.filter((o) => o.endedAt !== null).map((u) => ({ ...viewOf(u), clientName: u.clientName })),
    commitments: await listCommitments({ ownerId: owner.id, clientNames: new Map(ownerships.map((o) => [o.clientId, o.clientName])) }),
    enrollments: await listEnrollmentsOfOwner(owner.id),
    conversations: [],
    timeline: await listTimelineForOwner({ ownerId: owner.id }),
  });
}

// ---------------------------------------------------------------- staff changes

const ownerNotFound = (id: number) => fail("owner_not_found", `Owner ${id} does not exist`);
const ownerMerged = (o: OwnerRecord) =>
  fail("owner_merged", "This owner was merged into another; make the change there.", { redirectTo: o.mergedIntoOwnerId });

/** Locks the Owner and refuses a missing or merged-away one. */
async function lockEditableOwner(tx: Tx, ownerId: number): Promise<{ owner: OwnerRecord } | { refusal: ReturnType<typeof fail> }> {
  const owner = await lockOwner(tx, ownerId);
  if (!owner) return { refusal: ownerNotFound(ownerId) };
  if (owner.mergedIntoOwnerId !== null) return { refusal: ownerMerged(owner) };
  return { owner };
}

const addressText = (a: OwnerRecord["address"]): string | null =>
  a ? [a.line1, a.line2, a.town, a.county, a.postcode].filter((p) => p.trim() !== "").join(", ") || null : null;

const shownValue = (field: ContactField, o: OwnerRecord): string | null =>
  field === "email" ? o.email ?? o.emailRaw : field === "phone" ? o.phone ?? o.phoneRaw : addressText(o.address);

async function updateContactCore(input: {
  ownerId: number;
  field: ContactField;
  value: ContactValue;
}): Promise<Result<{ owner: OwnerRecord }>> {
  const t = await now();
  const parsed = parseContactInput(input.field, input.value);
  if (!parsed.ok) return fail(parsed.code, parsed.message);
  return inTx(async (tx) => {
    const locked = await lockEditableOwner(tx, input.ownerId);
    if ("refusal" in locked) return locked.refusal;
    const before = locked.owner;
    const keyBefore = contactKey(input.field, before);
    await updateOwnerContact(tx, before.id, { [input.field]: parsed.write }, t);
    const after = (await lockOwner(tx, before.id))!;
    const keyAfter = contactKey(input.field, after);
    if (keyAfter === keyBefore) return ok({ owner: after });

    const existing = await findCurrentOverride(tx, { ownerId: before.id }, input.field);
    const { fileValue } = applyStaffEdit(existing, keyBefore);
    await saveOverride(tx, {
      target: { ownerId: before.id }, field: input.field, staffValue: keyAfter, fileValue, existing, at: t,
    });
    const from = shownValue(input.field, before);
    const to = shownValue(input.field, after);
    await appendTimeline({
      tx, ownerId: before.id, type: "owner.contact_edited", at: t,
      summary: `${input.field}: ${from ?? "(none)"} → ${to ?? "(none)"}`,
      payload: { field: input.field, from, to },
    });
    return ok({ owner: after });
  });
}

async function setDisputedCore(input: {
  receivableId: number;
  disputed: boolean;
  reason: string;
}): Promise<Result<{ receivable: ReceivableRecord }>> {
  const t = await now();
  const reason = input.reason.trim();
  if (input.disputed && reason === "") return fail("reason_required", "Say why this charge is disputed.");
  return inTx(async (tx) => {
    const before = await lockReceivable(tx, input.receivableId);
    if (!before) return fail("receivable_not_found", `Receivable ${input.receivableId} does not exist`);
    if (before.disputed === input.disputed) return ok({ receivable: before });

    const receivable = await setReceivableDisputedByStaff(
      tx, before.id, input.disputed ? { disputed: true, reason, at: t } : { disputed: false, at: t },
    );
    const existing = await findCurrentOverride(tx, { receivableId: before.id }, "disputed");
    const { fileValue } = applyStaffEdit(existing, before.notes);
    await saveOverride(tx, {
      target: { receivableId: before.id }, field: "disputed", staffValue: input.disputed, fileValue, existing, at: t,
    });
    // Joint owners are each liable, so each one's page records it.
    for (const ownerId of await currentOwnerIdsOfUnit(tx, before.unitId)) {
      await appendTimeline({
        tx, ownerId, type: input.disputed ? "owner.disputed_set" : "owner.disputed_cleared", at: t,
        summary: input.disputed ? `${before.demandRef}: ${reason}` : `${before.demandRef}${reason ? `: ${reason}` : ""}`,
        payload: { receivableId: before.id, demandRef: before.demandRef, reason: reason || null, previousNote: before.disputedNote },
      });
    }
    return ok({ receivable });
  });
}

/** Running enrollments stop with a reason; one timeline event for each. Returns how many. */
async function holdEnrollments(tx: Tx, ownerId: number, code: string, detail: string, at: Date): Promise<number> {
  const ids = await holdRunningEnrollments(tx, ownerId, code, detail, at);
  for (const enrollmentId of ids) {
    await appendTimeline({
      tx, ownerId, type: "enrollment.held", at, refs: { enrollmentId }, summary: detail, payload: { code },
    });
  }
  return ids.length;
}

async function setDoNotContactCore(input: {
  ownerId: number;
  dnc: boolean;
  reason: string;
}): Promise<Result<{ owner: OwnerRecord; heldEnrollments: number }>> {
  const t = await now();
  const reason = input.reason.trim();
  if (input.dnc && reason === "") return fail("reason_required", "Say why this owner must not be contacted.");
  return inTx(async (tx) => {
    const locked = await lockEditableOwner(tx, input.ownerId);
    if ("refusal" in locked) return locked.refusal;
    const before = locked.owner;
    if (before.dnc === input.dnc) return ok({ owner: before, heldEnrollments: 0 });

    await setOwnerDncByStaff(tx, before.id, input.dnc ? { dnc: true, reason, at: t } : { dnc: false, at: t });
    const existing = await findCurrentOverride(tx, { ownerId: before.id }, "dnc");
    const { fileValue } = applyStaffEdit(existing, before.dncNote);
    await saveOverride(tx, { target: { ownerId: before.id }, field: "dnc", staffValue: input.dnc, fileValue, existing, at: t });
    await appendTimeline({
      tx, ownerId: before.id, type: input.dnc ? "owner.dnc_set" : "owner.dnc_cleared", at: t,
      summary: reason,
      payload: { reason: reason || null, previousNote: before.dncNote },
    });
    const heldEnrollments = input.dnc ? await holdEnrollments(tx, before.id, "dnc", "Owner is do not contact", t) : 0;
    return ok({ owner: (await lockOwner(tx, before.id))!, heldEnrollments });
  });
}

export async function pauseAutomations(input: { ownerId: number; reason: string }): Promise<Result<{ owner: OwnerRecord }>> {
  const t = await now();
  const reason = input.reason.trim();
  return inTx(async (tx) => {
    const locked = await lockEditableOwner(tx, input.ownerId);
    if ("refusal" in locked) return locked.refusal;
    if (locked.owner.automationPaused) return ok({ owner: locked.owner });

    await pauseOwnerAutomations(tx, locked.owner.id, t);
    await appendTimeline({
      tx, ownerId: locked.owner.id, type: "owner.paused", at: t, summary: reason, payload: { reason: reason || null },
    });
    await holdEnrollments(tx, locked.owner.id, "paused_staff", "Paused by staff", t);
    return ok({ owner: (await lockOwner(tx, locked.owner.id))! });
  });
}

async function resumeAutomationsCore(input: { ownerId: number }): Promise<Result<{ owner: OwnerRecord; resumed: number }>> {
  const t = await now();
  return inTx(async (tx) => {
    const locked = await lockEditableOwner(tx, input.ownerId);
    if ("refusal" in locked) return locked.refusal;
    const before = locked.owner;
    if (before.deceased) return fail("owner_deceased", "This owner is deceased; automated email stays off.");
    if (!before.automationPaused && before.stoppedByReplyAt === null) return ok({ owner: before, resumed: 0 });

    await clearOwnerAutomationStops(tx, before.id, t);
    await appendTimeline({
      tx, ownerId: before.id, type: "owner.resumed", at: t,
      summary: before.automationPaused ? "Pause lifted" : "Stop after reply lifted",
      payload: { wasPaused: before.automationPaused, wasStoppedByReply: before.stoppedByReplyAt !== null },
    });
    // The held enrollments are released by the automation service's re-check, not here.
    return ok({ owner: (await lockOwner(tx, before.id))!, resumed: await countHeldEnrollments(tx, before.id) });
  });
}

// ---------------------------------------------------------------- changes that can hold or release enrollments
// Each runs after the change has committed, so the automation check reads the new facts.

export async function updateContact(input: Parameters<typeof updateContactCore>[0]) {
  const result = await updateContactCore(input);
  if (result.ok) await reevaluateOwner({ ownerId: input.ownerId });
  return result;
}

export async function setDisputed(input: Parameters<typeof setDisputedCore>[0]) {
  const result = await setDisputedCore(input);
  if (result.ok) {
    for (const c of await listCoOwners([result.value.receivable.unitId])) await reevaluateOwner({ ownerId: c.ownerId });
  }
  return result;
}

export async function setDoNotContact(input: Parameters<typeof setDoNotContactCore>[0]) {
  const result = await setDoNotContactCore(input);
  if (result.ok && !input.dnc) await reevaluateOwner({ ownerId: input.ownerId });
  return result;
}

export async function resumeAutomations(input: Parameters<typeof resumeAutomationsCore>[0]) {
  const result = await resumeAutomationsCore(input);
  if (result.ok) await reevaluateOwner({ ownerId: input.ownerId });
  return result;
}
