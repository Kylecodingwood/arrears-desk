// Import: upload, column mapping, preview and staff decisions. Nothing here
// touches the ledger; committing a batch is a separate step. Each function
// reads `now()` once and runs in at most one transaction.
import { createHash } from "node:crypto";

import {
  advisoryLockImport, linkRowsToReceivables, listSkippedRows, markCommitted,
  decideSuggestions, deleteDecisions, deleteRows, getBatch, insertBatch, lastCommittedAtForSha,
  lastCommittedRowsByDemandRef, listBatches as dbListBatches, listDecisions, listSuggestions, markCancelled,
  markMapped, markPreviewed, replaceRows, suggestionById, suggestionsByName, upsertDecision, upsertSuggestion,
  type BatchListItem, type BatchRecord, type DbDateFormat, type RowRecord, type SuggestionOwners,
} from "@/db/import";
import {
  archiveUnit, clearUnitSold, endOwnership, insertClient, insertDevelopment, insertOwnership, insertReceivable,
  insertUnit, listCurrentOverrides, mergeSnapshot, setReceivableDisputedFromNote, setUnitSold, snapshotForReconcile,
  supersedeOverrides, unarchiveUnit, updateReceivableFromFile,
} from "@/db/ledger";
import {
  insertOwner, mergeOwners, setOwnerDeceasedFromNote, setOwnerDncFromNote, suggestionIdByAnchors, updateOwnerContact,
} from "@/db/owners";
import { ConflictError, withTx, type Tx } from "@/db/tx";
import { mappingProblem, suggestMapping } from "@/domain/importBatch";
import { mergeBlockers, type MergeBlocker } from "@/domain/merge";
import {
  inferDateFormat, parseCsv, toCsv, type DateFormat, type DateFormatInference,
} from "@/domain/parse";
import {
  reconcile, skipReasonText, unitKeyOf, type ColumnMapping, type DecisionKind, type DecisionItem, type FieldWrite,
  type Preview, type ReconcileResult, type RowOutcome, type WritePlan,
} from "@/domain/reconcile";
import { now } from "@/lib/clock";
import { reevaluateOwner } from "@/services/automation";
import { appendTimeline } from "@/services/timeline";
import { fail, ok, type Failure, type Result } from "@/lib/result";

// The file formats the domain parses are DD/MM and MM/DD; the database column stores DMY and MDY.
const toDbFormat = (f: DateFormat): DbDateFormat => (f === "DD/MM" ? "DMY" : "MDY");
const fromDbFormat = (f: DbDateFormat | null): DateFormat | null => (f === "DMY" ? "DD/MM" : f === "MDY" ? "MM/DD" : null);

/** Runs `fn` in a transaction and turns a lost race on a state update into a refusal instead of an error. */
async function inTx<T>(fn: (tx: Tx) => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await withTx(fn);
  } catch (error) {
    if (error instanceof ConflictError) {
      return fail("conflict", "The batch was changed by someone else. Reload and try again.");
    }
    throw error;
  }
}

const NOT_FOUND = (id: number): Failure => fail("batch_not_found", `Import batch ${id} does not exist`);

const NOT_EDITABLE = (b: BatchRecord): Failure =>
  fail("batch_not_editable", `This import is ${b.status} and can no longer be changed`);

function isOpen(b: BatchRecord): boolean {
  return b.status === "uploaded" || b.status === "mapped" || b.status === "previewed";
}

// ---------------------------------------------------------------- upload

export type UploadResult = {
  batchId: number;
  rowCount: number;
  header: string[];
  suggestedMapping: ColumnMapping;
  sameFileImportedAt?: Date;
};

export async function uploadBatch(input: { fileName: string; content: string }): Promise<Result<UploadResult>> {
  const t = await now();
  const { content } = input;
  if (content.trim() === "") return fail("file_empty", "The file is empty");
  if (content.includes("�")) return fail("file_encoding_invalid", "The file is not valid UTF-8 text");
  const { header, rows } = parseCsv(content);
  if (header.length < 2) return fail("file_not_csv", "The file does not look like a CSV (the first line has one column)");
  if (rows.length === 0) return fail("file_no_rows", "The file has a header but no data rows");

  const sha256 = createHash("sha256").update(content).digest("hex");
  return inTx(async (tx) => {
    const sameFileImportedAt = await lastCommittedAtForSha(tx, sha256);
    const batchId = await insertBatch(tx, {
      fileName: input.fileName, sha256, content, rowCount: rows.length, createdAt: t,
    });
    return ok({
      batchId, rowCount: rows.length, header, suggestedMapping: suggestMapping(header),
      ...(sameFileImportedAt ? { sameFileImportedAt } : {}),
    });
  });
}

// ---------------------------------------------------------------- mapping

export type MappingStep = {
  status: BatchRecord["status"];
  header: string[];
  sampleRows: string[][];
  mapping: ColumnMapping;
  /** The format staff confirmed earlier, if any (DD/MM or MM/DD). */
  dateFormat: DateFormat | null;
  /** What the file proves: one candidate when it is certain, none when staff must choose. */
  dateFormatInference: DateFormatInference;
};

export async function getMappingStep(input: { batchId: number }): Promise<Result<MappingStep>> {
  return inTx(async (tx) => {
    const batch = await getBatch(tx, input.batchId);
    if (!batch) return NOT_FOUND(input.batchId);
    const { header, rows } = parseCsv(batch.fileContent);
    const mapping = batch.columnMapping ?? suggestMapping(header);
    const dueCol = mapping.dueDate;
    const dates = dueCol === undefined ? [] : rows.map((r) => r[dueCol] ?? "");
    return ok({
      status: batch.status, header, sampleRows: rows.slice(0, 5), mapping,
      dateFormat: fromDbFormat(batch.dateFormat), dateFormatInference: inferDateFormat(dates),
    });
  });
}

export async function saveMapping(input: {
  batchId: number;
  mapping: ColumnMapping;
  dateFormat?: DateFormat | null;
}): Promise<Result<{ batchId: number }>> {
  const t = await now();
  return inTx(async (tx) => {
    const batch = await getBatch(tx, input.batchId);
    if (!batch) return NOT_FOUND(input.batchId);
    if (!isOpen(batch)) return NOT_EDITABLE(batch);
    const { header, rows } = parseCsv(batch.fileContent);
    const problem = mappingProblem(input.mapping, header.length);
    if (problem) return fail(problem.code, problem.message, problem);
    // Rule 1: the system suggests a date format, staff decide.
    if (input.dateFormat === undefined || input.dateFormat === null) {
      return fail("date_format_required", "Choose the date format of the file (DD/MM/YYYY or MM/DD/YYYY) before continuing");
    }
    if (input.dateFormat !== "DD/MM" && input.dateFormat !== "MM/DD") {
      return fail("date_format_invalid", "The date format must be DD/MM or MM/DD");
    }
    const dueCol = input.mapping.dueDate!;
    await deleteRows(tx, batch.id);
    await deleteDecisions(tx, batch.id);
    await markMapped(tx, batch.id, {
      columnMapping: input.mapping, dateFormat: toDbFormat(input.dateFormat),
      evidence: inferDateFormat(rows.map((r) => r[dueCol] ?? "")), at: t,
    });
    return ok({ batchId: batch.id });
  });
}

// ---------------------------------------------------------------- reconcile

type Reconciled = ReconcileResult & { cells: string[][] };

/** The same computation for preview, decisions and (later) commit: file + ledger + staff answers -> plan. */
async function reconcileBatch(tx: Tx, batch: BatchRecord): Promise<Reconciled> {
  const { header, rows } = parseCsv(batch.fileContent);
  const result = reconcile({
    rows,
    mapping: batch.columnMapping ?? {},
    dateFormat: fromDbFormat(batch.dateFormat),
    columnCount: header.length,
    existing: await snapshotForReconcile(tx),
    prevRows: await lastCommittedRowsByDemandRef(tx),
    overrides: await listCurrentOverrides(tx),
    decisions: await listDecisions(tx, batch.id),
    suggestions: await listSuggestions(tx),
    mergeSnapshot: await mergeSnapshot(tx),
  });
  return { ...result, cells: rows };
}

export async function previewBatch(input: { batchId: number }): Promise<Result<Preview>> {
  const t = await now();
  return inTx(async (tx) => {
    const batch = await getBatch(tx, input.batchId);
    if (!batch) return NOT_FOUND(input.batchId);
    if (batch.status === "uploaded") return fail("batch_not_mapped", "Confirm the column mapping and date format first");
    if (batch.status !== "mapped" && batch.status !== "previewed") return NOT_EDITABLE(batch);

    const { preview, plan, fingerprint, cells } = await reconcileBatch(tx, batch);

    const records: RowRecord[] = preview.rows.map((r) => ({
      rowNumber: r.rowNumber, rawCells: cells[r.rowNumber - 2], clientKey: r.clientKey, unitRefKey: r.unitRefKey,
      demandRefKey: r.demandRefKey, normalized: r.normalized, outcome: r.outcome, cleanings: r.cleanings,
      skipReasons: r.skipReasons,
    }));
    await replaceRows(tx, batch.id, records);

    const ownerOfAnchor = new Map<string, number | null>();
    for (const group of preview.mergeSuggestions) {
      for (const s of group.suggestions) {
        ownerOfAnchor.set(s.anchorA, s.personA.ownerId);
        ownerOfAnchor.set(s.anchorB, s.personB.ownerId);
      }
    }
    for (const s of plan.suggestions) {
      await upsertSuggestion(tx, {
        ...s, ownerAId: ownerOfAnchor.get(s.anchorA) ?? null, ownerBId: ownerOfAnchor.get(s.anchorB) ?? null,
        batchId: batch.id,
      });
    }

    await markPreviewed(tx, batch.id, {
      fingerprint, at: t,
      summary: {
        counts: preview.counts, newClients: preview.newClients.length, undecided: preview.undecided,
        mergeSuggestions: preview.mergeSuggestions.length, noUsableEmail: preview.noUsableEmail.length,
        ownerChanges: preview.ownerChanges.length, missingUnits: preview.missingUnits.length,
      },
    });
    return ok(preview);
  });
}

// ---------------------------------------------------------------- decisions

const DECISION_KINDS: readonly DecisionKind[] = ["unit_owner_conflict", "contact_conflict", "missing_unit"];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Is `choice` one of the answers the preview offered for this item? */
function choiceOffered(item: DecisionItem, choice: unknown): boolean {
  if (item.kind === "missing_unit") return choice === "archive" || choice === "keep";
  if (!isRecord(choice)) return false;
  if (item.kind === "unit_owner_conflict") {
    if (choice.skip === true) return true;
    return typeof choice.ownerNameKey === "string"
      && item.options.some((o) => isRecord(o) && o.ownerNameKey === choice.ownerNameKey);
  }
  if (!("value" in choice)) return false;
  return choice.value === null || item.options.some((o) => isRecord(o) && o.value === choice.value);
}

export async function saveDecision(input: {
  batchId: number;
  kind: DecisionKind;
  subjectKey: string;
  choice: unknown;
}): Promise<Result<{ remaining: number }>> {
  const t = await now();
  return inTx(async (tx) => {
    const batch = await getBatch(tx, input.batchId);
    if (!batch) return NOT_FOUND(input.batchId);
    if (batch.status === "uploaded") return fail("batch_not_mapped", "Confirm the column mapping and date format first");
    if (batch.status !== "mapped" && batch.status !== "previewed") return NOT_EDITABLE(batch);
    if (!DECISION_KINDS.includes(input.kind)) return fail("decision_kind_invalid", `Unknown decision kind: ${String(input.kind)}`);

    const before = await reconcileBatch(tx, batch);
    const item = before.preview.decisionsRequired.find((d) => d.kind === input.kind && d.subjectKey === input.subjectKey);
    if (!item) return fail("decision_not_needed", "The file does not need a decision for this item");
    if (!choiceOffered(item, input.choice)) return fail("decision_choice_invalid", "That is not one of the offered answers");

    await upsertDecision(tx, { batchId: batch.id, kind: input.kind, subjectKey: input.subjectKey, choice: input.choice, at: t });
    const after = await reconcileBatch(tx, batch);
    return ok({ remaining: after.preview.undecided });
  });
}

export type MergeDecision = "merge" | "distinct" | "pending";

export async function decideMergeSuggestion(
  input: ({ nameKey: string } | { suggestionId: number }) & { batchId: number; decision: MergeDecision },
): Promise<Result<{ blockers?: MergeBlocker[] }>> {
  const t = await now();
  if (!["merge", "distinct", "pending"].includes(input.decision)) {
    return fail("merge_decision_invalid", "The decision must be merge, distinct or pending");
  }
  return inTx(async (tx) => {
    const batch = await getBatch(tx, input.batchId);
    if (!batch) return NOT_FOUND(input.batchId);
    if (!isOpen(batch)) return NOT_EDITABLE(batch);

    let rows: SuggestionOwners[];
    if ("suggestionId" in input) {
      const one = await suggestionById(tx, input.suggestionId);
      rows = one ? [one] : [];
    } else {
      rows = await suggestionsByName(tx, input.nameKey, batch.id);
    }
    if (rows.length === 0) return fail("suggestion_not_found", "There is no such merge suggestion");

    if (input.decision === "merge") {
      const snapshot = await mergeSnapshot(tx);
      const blocked = rows.flatMap((s) => {
        if (s.ownerAId === null || s.ownerBId === null || s.ownerAId === s.ownerBId) return [];
        const blockers = mergeBlockers(
          { ownerId: Math.min(s.ownerAId, s.ownerBId) }, { ownerId: Math.max(s.ownerAId, s.ownerBId) }, snapshot,
        );
        return blockers.length === 0 ? [] : [{ suggestionId: s.id, anchorA: s.anchorA, anchorB: s.anchorB, blockers }];
      });
      if (blocked.length > 0) {
        return fail("merge_blocked", "These people cannot be merged yet", { blockers: blocked.flatMap((b) => b.blockers), suggestions: blocked });
      }
    }
    await decideSuggestions(tx, rows.map((s) => s.id), input.decision, batch.id, t);
    return ok({});
  });
}

// ---------------------------------------------------------------- cancel, list

export async function cancelBatch(input: { batchId: number }): Promise<Result<Record<string, never>>> {
  const t = await now();
  return inTx(async (tx) => {
    const batch = await getBatch(tx, input.batchId);
    if (!batch) return NOT_FOUND(input.batchId);
    if (!isOpen(batch)) return NOT_EDITABLE(batch);
    await markCancelled(tx, batch.id, t);
    return ok({});
  });
}

export async function listBatches(): Promise<Result<BatchListItem[]>> {
  return inTx(async (tx) => ok(await dbListBatches(tx)));
}

// ---------------------------------------------------------------- commit

export type CommitSummary = {
  rows: Record<RowOutcome, number>;
  clientsCreated: number;
  developmentsCreated: number;
  unitsCreated: number;
  unitsArchived: number;
  unitsUnarchived: number;
  ownersCreated: number;
  ownersUpdated: number;
  ownersMerged: number;
  ownershipsStarted: number;
  ownershipsEnded: number;
  receivablesCreated: number;
  receivablesUpdated: number;
  /** Owners whose do-not-contact or deceased flag was set: their automation enrollments must be re-checked. */
  flaggedOwnerIds: number[];
};

const NO_VALUE: FieldWrite = { status: "missing", value: null, raw: null, address: null };

const EVENT_LABEL: Record<string, string> = {
  "import.owner_created": "owner created",
  "import.field_changed": "details changed",
  "import.override_superseded": "staff change replaced by the file",
  "import.flag_set": "flag set from a note",
  "import.ownership_ended": "no longer owns a unit",
  "import.ownership_started": "owns a new unit",
  "import.unit_archived": "unit archived",
  "import.unit_unarchived": "unit unarchived",
};

/** Applies the plan the preview showed. Everything here runs in the commit transaction; a throw rolls it all back. */
async function applyPlan(tx: Tx, batch: BatchRecord, plan: WritePlan, preview: Preview, t: Date): Promise<Result<CommitSummary>> {
  const existing = await snapshotForReconcile(tx);
  const snapshot = await mergeSnapshot(tx);

  // Merges are checked again against what the database holds now, before anything is written.
  for (const m of plan.ownerMerges) {
    const blockers = mergeBlockers({ ownerId: m.keepOwnerId }, { ownerId: m.absorbOwnerId }, snapshot);
    if (blockers.length > 0) return fail("merge_blocked", "Two of the people to be merged cannot be merged yet", { merge: m, blockers });
  }

  const absorbedInto = new Map<number, number>();
  const events = new Map<number, Array<{ type: string; detail: Record<string, unknown> }>>();
  const note = (ownerId: number, type: string, detail: Record<string, unknown>) => {
    const list = events.get(ownerId) ?? [];
    list.push({ type, detail });
    events.set(ownerId, list);
  };
  const resolve = (id: number): number => absorbedInto.get(id) ?? id;
  const ownerName = new Map(existing.owners.map((o) => [o.id, o.displayName]));

  // 4. merges between Owners that already exist
  for (const m of plan.ownerMerges) {
    const suggestionId = await suggestionIdByAnchors(tx, m.anchorA, m.anchorB);
    if (suggestionId === null) throw new Error(`merge suggestion ${m.anchorA} / ${m.anchorB} is missing`);
    await mergeOwners(tx, { keepId: m.keepOwnerId, absorbId: m.absorbOwnerId, suggestionId, at: t, batchId: batch.id });
    absorbedInto.set(m.absorbOwnerId, m.keepOwnerId);
  }

  // 5. ledger: clients, developments, units
  const clientKeyById = new Map(existing.clients.map((c) => [c.id, c.nameKey]));
  const clientIds = new Map(existing.clients.map((c) => [c.nameKey, c.id]));
  for (const c of plan.newClients) {
    const id = await insertClient(tx, { name: c.name, nameKey: c.clientKey, at: t, batchId: batch.id });
    clientIds.set(c.clientKey, id);
    clientKeyById.set(id, c.clientKey);
  }
  const devKey = (clientKey: string, developmentKey: string) => `${clientKey}\u0000${developmentKey}`;
  const developmentIds = new Map(
    existing.developments.map((d) => [devKey(clientKeyById.get(d.clientId)!, d.nameKey), d.id]),
  );
  for (const d of plan.newDevelopments) {
    const id = await insertDevelopment(tx, {
      clientId: clientIds.get(d.clientKey)!, name: d.name, nameKey: d.developmentKey, at: t, batchId: batch.id,
    });
    developmentIds.set(devKey(d.clientKey, d.developmentKey), id);
  }
  const unitIds = new Map(existing.units.map((u) => [unitKeyOf(clientKeyById.get(u.clientId)!, u.unitRef), u.id]));
  for (const u of plan.newUnits) {
    const id = await insertUnit(tx, {
      clientId: clientIds.get(u.clientKey)!, developmentId: developmentIds.get(devKey(u.clientKey, u.developmentKey))!,
      unitRef: u.unitRef, block: u.block, at: t, batchId: batch.id,
    });
    unitIds.set(unitKeyOf(u.clientKey, u.unitRef), id);
  }
  const currentOwnersOfUnit = (unitKey: string): number[] => {
    const unitId = unitIds.get(unitKey);
    return [...new Set(existing.ownerships.filter((o) => o.unitId === unitId).map((o) => resolve(o.ownerId)))];
  };
  for (const key of plan.unarchiveUnits) {
    await unarchiveUnit(tx, unitIds.get(key)!);
    for (const ownerId of currentOwnersOfUnit(key)) note(ownerId, "import.unit_unarchived", { unit: key });
  }
  for (const key of plan.archiveUnits) {
    await archiveUnit(tx, unitIds.get(key)!, batch.id, t);
    for (const ownerId of currentOwnersOfUnit(key)) note(ownerId, "import.unit_archived", { unit: key });
  }
  for (const s of plan.unitSold) await setUnitSold(tx, unitIds.get(s.unitKey)!, s.note, t);
  for (const key of plan.unitUnsold) await clearUnitSold(tx, unitIds.get(key)!);

  // owners
  const ownerIds = new Map<string, number>();
  const ownerIdOf = (key: string): number => {
    const known = ownerIds.get(key);
    if (known !== undefined) return known;
    if (key.startsWith("id:")) return resolve(Number.parseInt(key.slice(3), 10));
    throw new Error(`unknown owner ${key}`);
  };
  let ownersCreated = 0;
  let ownersUpdated = 0;
  for (const o of plan.owners) {
    if (o.existingId === null) {
      ownerIds.set(o.ownerKey, await insertOwner(tx, {
        displayName: o.displayName, nameKey: o.nameKey, email: o.email ?? NO_VALUE, phone: o.phone ?? NO_VALUE,
        address: o.address ?? NO_VALUE, at: t, batchId: batch.id,
      }));
      ownersCreated++;
    } else {
      ownerIds.set(o.ownerKey, resolve(o.existingId));
      if (o.email || o.phone || o.address) {
        await updateOwnerContact(tx, resolve(o.existingId), { email: o.email, phone: o.phone, address: o.address }, t);
        ownersUpdated++;
      }
    }
  }

  // ownerships: the old ones end first, then the new ones start
  let ownershipsStarted = 0;
  for (const e of plan.endedOwnerships) {
    await endOwnership(tx, { unitId: unitIds.get(e.unitKey)!, ownerId: resolve(e.ownerId), at: t, batchId: batch.id });
  }
  for (const o of plan.ownerships) {
    const ownerId = ownerIdOf(o.ownerKey);
    const started = await insertOwnership(tx, {
      unitId: unitIds.get(o.unitKey)!, ownerId, filePosition: o.filePosition, at: t, batchId: batch.id, resume: o.resume,
    });
    if (started) {
      ownershipsStarted++;
      note(ownerId, "import.ownership_started", started === "resumed" ? { unit: o.unitKey, resumed: true } : { unit: o.unitKey });
    }
  }

  // receivables
  const receivableIds = new Map<string, number>();
  let receivablesCreated = 0;
  for (const r of plan.receivables) {
    const fields = {
      demandType: r.demandType, period: r.period, amountCents: r.amountCents, paidCents: r.paidCents,
      dueDate: r.dueDate, notes: r.notes,
    };
    let id: number;
    if (r.op === "create") {
      id = await insertReceivable(tx, {
        ...fields, clientId: clientIds.get(r.clientKey)!, unitId: unitIds.get(r.unitKey)!, demandRef: r.demandRef,
        at: t, batchId: batch.id,
      });
      receivablesCreated++;
    } else {
      id = r.existingId!;
      await updateReceivableFromFile(tx, id, { ...fields, at: t, batchId: batch.id });
    }
    receivableIds.set(`${r.clientKey}|${r.demandRef}`, id);
  }
  for (const d of plan.receivableDisputed) {
    await setReceivableDisputedFromNote(tx, receivableIds.get(`${d.clientKey}|${d.demandRef}`)!, d.note, t);
  }

  // flags from notes, and the staff changes the file replaced
  const flaggedOwnerIds = new Set<number>();
  for (const f of plan.ownerFlags) {
    const ownerId = ownerIdOf(f.ownerKey);
    if (f.flag === "dnc") await setOwnerDncFromNote(tx, ownerId, f.note, t);
    else await setOwnerDeceasedFromNote(tx, ownerId, f.note, t);
    flaggedOwnerIds.add(ownerId);
  }
  await supersedeOverrides(tx, plan.supersededOverrides, batch.id, t);

  // 6. each stored row learns which Receivable it became
  await linkRowsToReceivables(tx, batch.id);

  // 7. timeline: one import entry per affected Owner, plus the merge entries
  for (const e of plan.events) note(ownerIdOf(e.ownerKey), e.type, e.detail);
  for (const [ownerId, list] of events) {
    const labels = [...new Set(list.map((e) => EVENT_LABEL[e.type] ?? e.type))];
    await appendTimeline({
      tx, ownerId, type: "import.committed", at: t, refs: { importBatchId: batch.id },
      summary: `${batch.fileName}: ${labels.join(", ")}`, payload: { file: batch.fileName, events: list },
    });
  }
  for (const m of plan.ownerMerges) {
    const keepName = ownerName.get(m.keepOwnerId) ?? `owner ${m.keepOwnerId}`;
    const absorbName = ownerName.get(m.absorbOwnerId) ?? `owner ${m.absorbOwnerId}`;
    const refs = { importBatchId: batch.id };
    await appendTimeline({ tx, ownerId: m.keepOwnerId, type: "owner.merged", at: t, refs, summary: `Merged with ${absorbName}`, payload: { absorbed: m.absorbOwnerId } });
    await appendTimeline({ tx, ownerId: m.absorbOwnerId, type: "owner.merged", at: t, refs, summary: `Merged into ${keepName}`, payload: { mergedInto: m.keepOwnerId } });
  }

  const summary: CommitSummary = {
    rows: preview.counts,
    clientsCreated: plan.newClients.length,
    developmentsCreated: plan.newDevelopments.length,
    unitsCreated: plan.newUnits.length,
    unitsArchived: plan.archiveUnits.length,
    unitsUnarchived: plan.unarchiveUnits.length,
    ownersCreated,
    ownersUpdated,
    ownersMerged: plan.ownerMerges.length,
    ownershipsStarted,
    ownershipsEnded: plan.endedOwnerships.length,
    receivablesCreated,
    receivablesUpdated: new Set(preview.changes.filter((c) => c.entity === "receivable").map((c) => c.subject)).size,
    flaggedOwnerIds: [...flaggedOwnerIds].sort((a, b) => a - b),
  };
  await markCommitted(tx, batch.id, { summary, at: t });
  return ok(summary);
}

export async function commitBatch(input: { batchId: number }): Promise<Result<{ summary: CommitSummary }>> {
  const t = await now();
  const committed = await inTx(async (tx) => {
    await advisoryLockImport(tx);
    const batch = await getBatch(tx, input.batchId);
    if (!batch) return NOT_FOUND(input.batchId);
    if (batch.status === "committed") return fail("batch_already_committed", "This import has already been committed");
    if (batch.status === "cancelled") return NOT_EDITABLE(batch);
    if (batch.status !== "previewed") return fail("batch_not_previewed", "Preview the import before committing it");

    // The ledger, the decisions or the merge answers may have moved since staff looked at the preview.
    const result = await reconcileBatch(tx, batch);
    if (result.fingerprint !== batch.previewFingerprint) {
      return fail("preview_stale", "The preview is out of date. Preview the import again and check it before committing");
    }
    if (result.preview.undecided > 0) {
      return fail("decisions_missing", `${result.preview.undecided} decision(s) still have to be made before committing`, {
        undecided: result.preview.undecided,
      });
    }
    const applied = await applyPlan(tx, batch, result.plan, result.preview, t);
    return applied.ok ? ok({ summary: applied.value }) : applied;
  });
  // Balances, units and contact details moved: running and held enrollments of those owners are looked at again,
  // once the import has committed so the ledger reads see it.
  if (committed.ok) for (const ownerId of committed.value.summary.flaggedOwnerIds) await reevaluateOwner({ ownerId });
  return committed;
}

// ---------------------------------------------------------------- skipped rows

export async function skippedRowsCsv(input: { batchId: number }): Promise<Result<{ fileName: string; csv: string }>> {
  return inTx(async (tx) => {
    const batch = await getBatch(tx, input.batchId);
    if (!batch) return NOT_FOUND(input.batchId);
    const skipped = await listSkippedRows(tx, batch.id);
    if (skipped.length === 0) return fail("no_skipped_rows", "This import has no skipped rows");
    const { header } = parseCsv(batch.fileContent);
    const lines = [
      [...header, "Row number", "Skip reason"],
      ...skipped.map((r) => [...r.rawCells, String(r.rowNumber), r.skipReasons.map(skipReasonText).join("; ")]),
    ];
    return ok({ fileName: `skipped-rows-${batch.fileName}`, csv: toCsv(lines) });
  });
}
