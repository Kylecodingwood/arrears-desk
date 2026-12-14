// Merging suggested duplicates: confirming in the preview leaves one Owner after
// commit; confirming later, for two Owners already in the ledger, moves the
// ownerships to the kept Owner and records the merge on the timeline.

import { check, resetDb, testPool } from "./_lib/db";
import { fileText, ORIGINAL, runImport } from "./_lib/import";

const decide = (item: { kind: string }) =>
  item.kind === "unit_owner_conflict" ? { ownerNameKey: "aoife byrne" }
    : item.kind === "contact_conflict" ? { value: "una.daly17@example.com" } : undefined;

const aoife = () => testPool.query<{ id: string; merged_into_owner_id: string | null }>(
  "select id, merged_into_owner_id from owner where name_key = 'aoife byrne' order by id");
const liveUnits = (ownerId: string) => testPool.query(
  "select 1 from unit_ownership where owner_id = $1 and ended_at is null", [ownerId]);

async function main() {
  const content = fileText(ORIGINAL);

  // ---- confirmed in the preview: one Owner
  await resetDb();
  const a = await runImport(content, { decide, merges: { "aoife byrne": "merge", "declan kennedy": "distinct" } });
  check(a.commit?.ok, `commit: ${JSON.stringify(a.commit)}`);
  const one = await aoife();
  check(one.rowCount === 1, "one Aoife Byrne Owner");
  check((await liveUnits(one.rows[0].id)).rowCount === 2, "on both Units");

  // ---- left unanswered: two Owners, no merge
  await resetDb();
  const b = await runImport(content, { decide, merges: { "declan kennedy": "distinct" } });
  check(b.commit?.ok, `commit without a merge answer: ${JSON.stringify(b.commit)}`);
  const two = await aoife();
  check(two.rowCount === 2, "two Aoife Byrne Owners while the suggestion is open");
  check(b.preview.mergeSuggestions.length > 0, "the suggestion was shown");

  // ---- confirmed later, both Owners already exist
  const later = await runImport(content, { decide, merges: { "aoife byrne": "merge" } });
  check(later.commit?.ok, `merge commit: ${JSON.stringify(later.commit)}`);
  const merged = await aoife();
  const kept = merged.rows.filter((r) => r.merged_into_owner_id === null);
  const gone = merged.rows.filter((r) => r.merged_into_owner_id !== null);
  check(kept.length === 1 && gone.length === 1 && gone[0].merged_into_owner_id === kept[0].id, "one Owner kept, one marked merged");
  check((await liveUnits(kept[0].id)).rowCount === 2, "the kept Owner holds both Units");
  check((await liveUnits(gone[0].id)).rowCount === 0, "the merged-away Owner holds none");
  const ev = await testPool.query("select owner_id from timeline_event where type = 'owner.merged' and import_batch_id = $1", [later.batchId]);
  check(ev.rowCount !== null && ev.rowCount >= 1, "the merge is on the timeline");

  console.log("owner-merge: OK");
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
