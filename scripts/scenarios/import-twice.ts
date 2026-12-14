// Importing the same file twice changes nothing (rule 3): the second batch is
// all unchanged, no table gains a row (Owner has no database key, so this
// count is the only guarantee), a committed batch is frozen, and skipped rows
// download with their reasons.

import { check, resetDb, testPool } from "./_lib/db";
import { fileText, ledgerCounts, ORIGINAL, runImport } from "./_lib/import";
import { parseCsv } from "@/domain/parse";

async function main() {
  const content = fileText(ORIGINAL);
  await resetDb();

  const decide = (item: { kind: string; options: unknown[] }) =>
    item.kind === "unit_owner_conflict" ? { ownerNameKey: "aoife byrne" }
      : item.kind === "contact_conflict" ? { value: "una.daly17@example.com" } : undefined;
  const merges = { "aoife byrne": "merge", "declan kennedy": "distinct" } as const;

  const first = await runImport(content, { fileName: "owners.csv", decide, merges });
  check(first.commit?.ok, `first commit: ${JSON.stringify(first.commit)}`);
  const s = first.commit.value.summary;
  check(s.clientsCreated === 2 && s.unitsCreated > 0 && s.receivablesCreated > 0, "first import creates the ledger");
  const before = await ledgerCounts();
  check(before.client === 2 && before.receivable === s.receivablesCreated, `ledger counts ${JSON.stringify(before)}`);

  // Aoife Byrne confirmed as one person: one Owner on two Units; Declan stays two people.
  const owners = await testPool.query<{ n: string }>("select count(*) as n from owner where name_key = 'aoife byrne'");
  check(owners.rows[0].n === "1", "Aoife Byrne is one Owner");
  const aoifeUnits = await testPool.query(
    "select 1 from unit_ownership o join owner w on w.id = o.owner_id where w.name_key = 'aoife byrne' and o.ended_at is null",
  );
  check(aoifeUnits.rowCount === 2, "with two Units");
  check((await testPool.query("select 1 from owner where name_key = 'declan kennedy'")).rowCount === 2, "Declan Kennedy stays two Owners");
  const rows = await testPool.query("select 1 from import_row where batch_id = $1 and receivable_id is not null", [first.batchId]);
  check(rows.rowCount === 38, `38 stored rows (37 + 1 duplicate) know their Receivable, got ${rows.rowCount}`);

  // the same batch cannot be committed again or edited
  const again = await first.svc.commitBatch({ batchId: first.batchId });
  check(!again.ok && again.code === "batch_already_committed", "committing twice is refused");
  const late = await first.svc.saveDecision({
    batchId: first.batchId, kind: "contact_conflict", subjectKey: "x", choice: { value: null },
  });
  check(!late.ok && late.code === "batch_not_editable", "saveDecision after commit fails");
  check((await ledgerCounts()).owner === before.owner, "a refused commit writes nothing");

  // skipped rows download with a reason column
  const csv = await first.svc.skippedRowsCsv({ batchId: first.batchId });
  check(csv.ok, "skipped rows download");
  const parsed = parseCsv(csv.value.csv);
  const reason = parsed.header.length - 1;
  check(parsed.header[reason] === "Skip reason" && parsed.header[reason - 1] === "Row number", "reason columns added");
  check(parsed.rows.length === first.preview.counts.skipped, "one line per skipped row");
  check(parsed.rows.every((r) => r[reason] !== ""), "every skipped row has a reason");
  const by = (ref: string) => parsed.rows.filter((r) => r.includes(ref)).map((r) => r[reason]);
  check(by("D-1021")[0].includes("ambiguous"), "D-1021 reason");
  check(by("D-1049").length === 2, "both D-1049 rows");
  check(parsed.rows.some((r) => r.includes("1.340,00")), "original cells are not cleaned");

  // the same file again
  const second = await runImport(content, { fileName: "owners-again.csv", decide, merges: {} });
  check(second.preview.counts.create === 0 && second.preview.counts.update === 0, `nothing new: ${JSON.stringify(second.preview.counts)}`);
  check(second.preview.counts.unchanged === 37 && second.preview.counts.deduplicated === 1, "all unchanged");
  check(second.preview.newClients.length === 0 && second.preview.mergeSuggestions.length === 0, "no new clients or suggestions");
  check(second.commit?.ok, `second commit: ${JSON.stringify(second.commit)}`);
  const after = await ledgerCounts();
  check(JSON.stringify(after) === JSON.stringify(before), `ledger unchanged: ${JSON.stringify(after)}`);
  const sum = second.commit.value.summary;
  check(sum.ownersCreated === 0 && sum.receivablesCreated === 0 && sum.ownershipsStarted === 0 && sum.ownershipsEnded === 0, "summary shows no change");
  check((await testPool.query("select 1 from timeline_event where import_batch_id = $1", [second.batchId])).rowCount === 0, "no timeline entries for an unchanged import");

  console.log("import-twice: OK");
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
