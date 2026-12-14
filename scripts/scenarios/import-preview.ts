// Import upload -> mapping -> preview -> decisions, against the sample file
// (nothing is committed): date format is never guessed, skipped rows have
// reasons, staff decisions and merge answers are kept, a cancelled batch is
// frozen, and a preview leaves the ledger untouched.

import { readFileSync } from "node:fs";

import { check, resetDb, testPool } from "./_lib/db";

async function count(table: string): Promise<number> {
  // Table names are literals from this file.
  const { rows } = await testPool.query<{ n: string }>(`select count(*) as n from ${table}`);
  return Number.parseInt(rows[0].n, 10);
}

async function main() {
  const svc = await import("@/services/import");
  const content = readFileSync("data/owners-and-receivables.csv", "utf8");

  await resetDb();

  // ---- upload
  check(!(await svc.uploadBatch({ fileName: "empty.csv", content: "  \n" })).ok, "an empty file is refused");
  const headerOnly = await svc.uploadBatch({ fileName: "h.csv", content: "Client,Development\n" });
  check(!headerOnly.ok && headerOnly.code === "file_no_rows", "a file with only a header is refused");
  check((await count("import_batch")) === 0, "refused uploads create no batch");

  const up = await svc.uploadBatch({ fileName: "owners-and-receivables.csv", content });
  check(up.ok, "upload succeeds");
  const batchId = up.value.batchId;
  check(up.value.rowCount === 47, `47 data rows, got ${up.value.rowCount}`);
  check(up.value.header.length === 20, "20 columns");
  check(Object.keys(up.value.suggestedMapping).length === 20, "every column is mapped by name");
  check(up.value.sameFileImportedAt === undefined, "not imported before");

  // ---- mapping: the date format is staff's choice (rule 1)
  const step = await svc.getMappingStep({ batchId });
  check(step.ok, "mapping step loads");
  check(step.value.dateFormatInference.candidates.join() === "DD/MM", "the file proves DD/MM");
  check(step.value.dateFormatInference.evidence.firstOver12 === 14, "14 values with a first part above 12");
  check(step.value.dateFormatInference.evidence.secondOver12 === 0, "no value with a second part above 12");

  const noFormat = await svc.saveMapping({ batchId, mapping: up.value.suggestedMapping });
  check(!noFormat.ok && noFormat.code === "date_format_required", "no date format -> date_format_required");
  const noClient = { ...up.value.suggestedMapping };
  delete noClient.client;
  const r1 = await svc.saveMapping({ batchId, mapping: noClient, dateFormat: "DD/MM" });
  check(!r1.ok && r1.code === "client_column_required", "Client column is required");
  const r2 = await svc.saveMapping({ batchId, mapping: { ...up.value.suggestedMapping, notes: 0 }, dateFormat: "DD/MM" });
  check(!r2.ok && r2.code === "mapping_duplicate_column", "one column for two fields is refused");
  const early = await svc.previewBatch({ batchId });
  check(!early.ok && early.code === "batch_not_mapped", "no preview before the mapping is confirmed");
  check((await testPool.query("select 1 from import_batch where status = 'uploaded'")).rowCount === 1, "still uploaded");

  check((await svc.saveMapping({ batchId, mapping: up.value.suggestedMapping, dateFormat: "DD/MM" })).ok, "mapping saved");
  const stored = await testPool.query<{ date_format: string; status: string }>("select date_format, status from import_batch");
  check(stored.rows[0].date_format === "DMY" && stored.rows[0].status === "mapped", "DD/MM is stored as DMY, batch mapped");

  // ---- preview
  const pv = await svc.previewBatch({ batchId });
  check(pv.ok, "preview succeeds");
  const p = pv.value;
  check(p.counts.create === 39 && p.counts.deduplicated === 1 && p.counts.skipped === 7 && p.counts.update === 0 && p.counts.unchanged === 0,
    `counts: ${JSON.stringify(p.counts)}`);
  check(p.newClients.join() === "Harbour Property Management,Liffey Block Management Ltd", "two new Clients");

  const skipped = p.rows.filter((r) => r.outcome === "skipped").map((r) => `${r.demandRefKey ?? ""}:${r.skipReasons.map((x) => x.code).join("+")}`).sort();
  const expectSkipped = [
    "D-1021:ambiguous_amount", "D-1154:empty_amount", "D-1161:invalid_amount", "D-1182:invalid_date",
    "D-1133:missing_unit_ref", "D-1049:conflicting_duplicate", "D-1049:conflicting_duplicate",
  ].sort();
  check(JSON.stringify(skipped) === JSON.stringify(expectSkipped), `skipped rows: ${skipped.join(" ")}`);

  const cleaned = (ref: string, field: string) => p.rows.some((r) => r.demandRefKey === ref && r.cleanings.some((c) => c.field === field));
  check(cleaned("D-1014", "amount"), "D-1014 amount cleaned");
  check(cleaned("D-1042", "dueDate"), "D-1042 date cleaned");
  check(p.rows.some((r) => r.cleanings.some((c) => c.from === "Harbourview" && c.to === "Harbour View")), "Harbourview cleaned");
  check(p.rows.some((r) => r.cleanings.some((c) => c.from === "FERGAL QUINN" && c.to === "Fergal Quinn")), "FERGAL QUINN cleaned");

  const names = p.mergeSuggestions.map((g) => g.nameKey).sort();
  check(names.join() === "aoife byrne,declan kennedy", `merge suggestions: ${names.join()}`);
  const aoife = p.mergeSuggestions.find((g) => g.nameKey === "aoife byrne")!.suggestions[0].evidence;
  check(aoife.email === "same" && aoife.phone === "same", "Aoife: same email and phone as evidence");
  check(!names.includes("una daly") && !names.includes("liam gallagher"), "a shared inbox is not a suggestion (rule 2)");

  const required = p.decisionsRequired.filter((d) => d.required);
  check(required.length === 2 && p.undecided === 2, "two decisions are needed");
  const ownerConflict = required.find((d) => d.kind === "unit_owner_conflict" && d.subjectKey.endsWith("|RI-N06"));
  check(ownerConflict, "RI-N06 owner conflict");
  const ev = JSON.stringify(ownerConflict.evidence);
  check(ev.includes("D-1315") && ev.includes("D-1007"), "evidence points at D-1315 / D-1007");
  const contact = required.find((d) => d.kind === "contact_conflict");
  check(contact && contact.subjectKey.includes("una daly") && contact.subjectKey.endsWith("|email"), "Una Daly email conflict");
  check(!p.decisionsRequired.some((d) => d.subjectKey.includes("sorcha") || d.subjectKey.includes("grainne") || d.subjectKey.includes("gráinne")),
    "an invalid or missing phone is not a conflict");

  const noEmail = p.noUsableEmail.map((x) => x.name);
  check(noEmail.includes("Gráinne Nolan") && noEmail.includes("Pádraig Murphy") && noEmail.includes("Emer O'Brien"), "owners without a usable email");
  check(p.noUsableEmail.find((x) => x.name === "Pádraig Murphy")?.raw?.includes("@@"), "the raw invalid email is kept");

  for (const flag of ["dnc", "disputed", "deceased", "sold"] as const) {
    check(p.flags.filter((f) => f.flag === flag && f.kind === "set").length === 1, `one ${flag} note`);
  }
  check(p.flags.find((f) => f.flag === "dnc")!.note.startsWith("DNC - solicitor acting"), "the note text is kept whole");

  const cents = (ref: string) => {
    const n = p.rows.find((r) => r.demandRefKey === ref)!.normalized as { amountCents: number; paidCents: number };
    return n.amountCents - n.paidCents;
  };
  check(cents("D-1112") === -12500 && cents("D-1119") === -12000, "negative outstanding kept");

  // ---- nothing is written to the ledger by a preview
  for (const table of ["client", "development", "unit", "owner", "unit_ownership", "receivable", "field_override"]) {
    check((await count(table)) === 0, `${table} untouched by a preview`);
  }
  check((await count("import_row")) === 47, "every row is stored with its outcome");
  const rowRows = await testPool.query<{ raw_cells: string[]; skip_reasons: Array<{ code: string }> }>(
    "select raw_cells, skip_reasons from import_row where row_number = 14",
  );
  check(rowRows.rows[0].raw_cells.includes("1.340,00") && rowRows.rows[0].skip_reasons[0].code === "ambiguous_amount", "raw cells and skip reason stored");
  check((await count("merge_suggestion")) === 2, "two pending merge suggestions stored");

  // same file, same mapping -> same preview
  const again = await svc.previewBatch({ batchId });
  check(again.ok && JSON.stringify(again.value) === JSON.stringify(p), "previewing again gives the same result");
  const fp1 = (await testPool.query<{ f: string }>("select preview_fingerprint as f from import_batch")).rows[0].f;
  check(/^[0-9a-f]{64}$/.test(fp1), "fingerprint stored");

  // ---- decisions
  const badChoice = await svc.saveDecision({ batchId, kind: "unit_owner_conflict", subjectKey: ownerConflict.subjectKey, choice: { ownerNameKey: "nobody" } });
  check(!badChoice.ok && badChoice.code === "decision_choice_invalid", "an answer that was not offered is refused");
  const unknown = await svc.saveDecision({ batchId, kind: "contact_conflict", subjectKey: "x|y|z|email", choice: { value: null } });
  check(!unknown.ok && unknown.code === "decision_not_needed", "a decision the file does not need is refused");
  const d1 = await svc.saveDecision({ batchId, kind: "unit_owner_conflict", subjectKey: ownerConflict.subjectKey, choice: { skip: true } });
  check(d1.ok && d1.value.remaining === 1, "one decision left");
  const d1b = await svc.saveDecision({ batchId, kind: "unit_owner_conflict", subjectKey: ownerConflict.subjectKey, choice: { ownerNameKey: "saoirse sheridan" } });
  check(d1b.ok && d1b.value.remaining === 1 && (await count("import_decision")) === 1, "changing an answer updates it, not adds");
  const d2 = await svc.saveDecision({ batchId, kind: "contact_conflict", subjectKey: contact.subjectKey, choice: { value: "una.daly17@example.com" } });
  check(d2.ok && d2.value.remaining === 0, "no decision left");

  const after = await svc.previewBatch({ batchId });
  check(after.ok && after.value.undecided === 0, "preview shows nothing undecided");
  check(after.value.rows.some((r) => r.skipReasons.some((x) => x.code === "unit_owner_not_chosen")), "rows of the owner not chosen are skipped");

  // ---- merge suggestions
  const merged = await svc.decideMergeSuggestion({ batchId, nameKey: "aoife byrne", decision: "merge" });
  check(merged.ok, "merge answer saved");
  const dist = await svc.decideMergeSuggestion({ batchId, nameKey: "declan kennedy", decision: "distinct" });
  check(dist.ok, "distinct answer saved");
  const stateRows = await testPool.query<{ name_key: string; decision: string; decided_batch_id: string }>(
    "select name_key, decision, decided_batch_id::text from merge_suggestion order by name_key",
  );
  check(stateRows.rows.map((r) => `${r.name_key}:${r.decision}`).join() === "aoife byrne:merge,declan kennedy:distinct", "answers stored for good");
  check(stateRows.rows.every((r) => r.decided_batch_id === String(batchId)), "answers remember their batch");
  const nobody = await svc.decideMergeSuggestion({ batchId, nameKey: "nobody", decision: "merge" });
  check(!nobody.ok && nobody.code === "suggestion_not_found", "unknown suggestion");
  const third = await svc.previewBatch({ batchId });
  check(third.ok && third.value.mergeSuggestions.length === 0, "answered suggestions are not asked again");
  const same = await svc.uploadBatch({ fileName: "again.csv", content });
  check(same.ok && same.value.sameFileImportedAt === undefined && same.value.batchId !== batchId, "a second upload is a new batch");

  // ---- cancel
  const list = await svc.listBatches();
  check(list.ok && list.value.length === 2 && list.value.some((b) => b.status === "previewed"), "listBatches");
  check((await svc.cancelBatch({ batchId })).ok, "cancel succeeds");
  const status = (await testPool.query<{ status: string; cancelled_at: Date }>("select status, cancelled_at from import_batch where id = $1", [batchId])).rows[0];
  check(status.status === "cancelled" && status.cancelled_at !== null, "batch is cancelled");
  const frozen = await svc.saveDecision({ batchId, kind: "contact_conflict", subjectKey: contact.subjectKey, choice: { value: null } });
  check(!frozen.ok && frozen.code === "batch_not_editable", "saveDecision after cancel -> batch_not_editable");
  const frozenPreview = await svc.previewBatch({ batchId });
  check(!frozenPreview.ok && frozenPreview.code === "batch_not_editable", "preview after cancel -> batch_not_editable");
  const frozenMap = await svc.saveMapping({ batchId, mapping: up.value.suggestedMapping, dateFormat: "DD/MM" });
  check(!frozenMap.ok && frozenMap.code === "batch_not_editable", "saveMapping after cancel -> batch_not_editable");
  const twice = await svc.cancelBatch({ batchId });
  check(!twice.ok && twice.code === "batch_not_editable", "cancelling twice is refused");
  const missing = await svc.cancelBatch({ batchId: 999 });
  check(!missing.ok && missing.code === "batch_not_found", "unknown batch");

  console.log("import-preview: OK");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    const { pool } = await import("@/lib/db");
    await pool.end();
    await (await import("./_lib/db")).testPool.end();
  });
