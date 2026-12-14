// Staff decisions gate the commit: an unanswered Unit owner conflict stops
// commitBatch and writes nothing; answering it (and re-previewing) lets it through.

import { check, resetDb } from "./_lib/db";
import { fileText, ledgerCounts, ORIGINAL, runImport } from "./_lib/import";

async function main() {
  await resetDb();
  const content = fileText(ORIGINAL);

  const open = await runImport(content, {
    fileName: "open.csv",
    decide: (item) => (item.kind === "contact_conflict" ? { value: "una.daly17@example.com" } : undefined),
  });
  check(open.preview.undecided > 0, "an owner conflict is still undecided");
  check(open.preview.decisionsRequired.some((d) => d.kind === "unit_owner_conflict" && d.subjectKey.endsWith("|RI-N06") && d.choice === null), "RI-N06 is the open one");
  check(open.commit && !open.commit.ok && open.commit.code === "decisions_missing", `commit refused: ${JSON.stringify(open.commit)}`);
  const empty = await ledgerCounts();
  check(Object.values(empty).every((n) => n === 0), `a refused commit writes nothing: ${JSON.stringify(empty)}`);

  // answer it, but do not re-preview: the stored preview is stale
  const saved = await open.svc.saveDecision({
    batchId: open.batchId, kind: "unit_owner_conflict", subjectKey: open.preview.decisionsRequired.find((d) => d.kind === "unit_owner_conflict" && d.choice === null)!.subjectKey,
    choice: { ownerNameKey: "aoife byrne" },
  });
  check(saved.ok, "decision saved");
  const stale = await open.svc.commitBatch({ batchId: open.batchId });
  check(!stale.ok && stale.code === "preview_stale", `a decision without a fresh preview is refused: ${JSON.stringify(stale)}`);
  check((await ledgerCounts()).receivable === 0, "still nothing written");

  const pv = await open.svc.previewBatch({ batchId: open.batchId });
  check(pv.ok && pv.value.undecided === 0, "the fresh preview has no open decisions");
  const done = await open.svc.commitBatch({ batchId: open.batchId });
  check(done.ok, `commit now succeeds: ${JSON.stringify(done)}`);
  check((await ledgerCounts()).receivable > 0, "the ledger is written");

  console.log("import-decisions: OK");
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
