// A corrected file after the original (rule 3): changed rows update, new
// payments move Paid, a new owner replaces the old one on a sold Unit, a Unit
// missing from the file can be archived, a fixed email replaces the broken one,
// and a staff-edited email survives a file that does not change it.

import { check, resetDb, testPool } from "./_lib/db";
import { fileText, ledgerCounts, ORIGINAL, runImport, UPDATE } from "./_lib/import";

async function one<T>(sql: string, params: unknown[] = []): Promise<T | undefined> {
  const { rows } = await testPool.query(sql, params);
  return rows[0] as T | undefined;
}

async function main() {
  await resetDb();
  const decide = (item: { kind: string; subjectKey: string }) =>
    item.kind === "unit_owner_conflict" ? { ownerNameKey: "aoife byrne" }
      : item.kind === "contact_conflict" ? { value: "una.daly17@example.com" }
        : item.kind === "missing_unit" ? "archive" : undefined;
  const merges = { "aoife byrne": "merge", "declan kennedy": "distinct" } as const;

  const first = await runImport(fileText(ORIGINAL), { fileName: "original.csv", decide, merges });
  check(first.commit?.ok, `original commits: ${JSON.stringify(first.commit)}`);
  const before = await ledgerCounts();

  const padraig = await one<{ email: string | null; email_status: string }>("select email, email_status from owner where name_key = 'padraig murphy' or display_name like 'P%draig Murphy'");
  check(padraig?.email_status === "invalid", "Padraig starts with an invalid email");
  const oldOwner = await one<{ id: string }>("select id from owner where display_name = 'Cathal Lynch'");
  check(oldOwner !== undefined, "Cathal Lynch is an Owner");
  const n04 = await one<{ id: string; is_sold: boolean }>("select u.id, u.is_sold from unit u where unit_ref = 'RI-N04'");
  check(n04?.is_sold === true, "RI-N04 is flagged sold by its note");
  const paid = async (ref: string) => Number((await one<{ paid_cents: string }>("select paid_cents from receivable where demand_ref = $1", [ref]))?.paid_cents);
  check((await paid("D-1273")) === 0 && (await paid("D-1210")) === 0, "nothing paid yet");

  // Staff edits made after the first import.
  const liam = await one<{ id: string }>("select id from owner where display_name = 'Liam Gallagher'");
  const deirdre = await one<{ id: string }>("select id from owner where display_name = 'Deirdre Dunne'");
  for (const [o, staff, file] of [[liam!.id, "liam.staff@example.com", "liam.gallagher26@example.com"], [deirdre!.id, "deirdre.staff@example.com", "deirdre.dunne23@example.com"]]) {
    await testPool.query("update owner set email = $2 where id = $1", [o, staff]);
    await testPool.query(
      "insert into field_override (owner_id, field, staff_value, file_value, set_at, updated_at) values ($1, 'email', to_jsonb($2::text), to_jsonb($3::text), now(), now())",
      [o, staff, file],
    );
  }

  const second = await runImport(fileText(UPDATE), { fileName: "update.csv", decide, merges: {} });
  check(second.commit?.ok, `update commits: ${JSON.stringify(second.commit)}`);
  const pc = second.preview.counts;
  check(pc.create > 0 && pc.update > 0, `the update creates and updates: ${JSON.stringify(pc)}`);

  // corrected and new payments
  check((await paid("D-1273")) === 115000, "D-1273 is now fully paid");
  check((await paid("D-1210")) === 50000, "D-1210 has a part payment");
  check((await one("select 1 from receivable where demand_ref = 'D-1322'")) !== undefined, "a new Receivable arrives");

  // Pádraig: the fixed email replaces the invalid one
  const p2 = await one<{ email: string | null; email_status: string }>("select email, email_status from owner where display_name like 'P%draig Murphy'");
  check(p2?.email === "padraig.murphy6@example.com" && p2.email_status === "valid", "Padraig's email is fixed");

  // owner change on RI-N04: Cathal ends, Ruth starts, sold flag released
  const ruth = await one<{ id: string }>("select id from owner where display_name = 'Ruth Delaney'");
  check(ruth !== undefined, "Ruth Delaney exists");
  const own = await testPool.query<{ owner_id: string; ended_at: Date | null }>("select owner_id, ended_at from unit_ownership where unit_id = $1", [n04!.id]);
  check(own.rows.some((r) => r.owner_id === ruth!.id && r.ended_at === null), "Ruth owns RI-N04 now");
  check(own.rows.some((r) => r.owner_id === oldOwner!.id && r.ended_at !== null), "Cathal's ownership is ended, not deleted");
  check((await one<{ is_sold: boolean }>("select is_sold from unit where id = $1", [n04!.id]))?.is_sold === false, "the sold flag is released");
  check(second.preview.ownerChanges.some((c) => c.unitKey.endsWith("|RI-N04")), "the preview announced the owner change");

  // MI-106 is missing from the update: archived by choice, its history kept
  check(second.preview.missingUnits.some((m) => m.unitRef === "MI-106"), "MI-106 is listed as missing");
  const mi106 = await one<{ archived_at: Date | null }>("select archived_at from unit where unit_ref = 'MI-106'");
  check(mi106?.archived_at != null, "MI-106 is archived");
  check((await one("select 1 from receivable where demand_ref = 'D-1294'")) !== undefined, "its Receivable is kept");

  // staff email edits
  const liamNow = await one<{ email: string }>("select email from owner where id = $1", [liam!.id]);
  check(liamNow?.email === "liam.staff@example.com", "an unchanged file keeps the staff-edited email");
  check((await one("select 1 from field_override where owner_id = $1 and field = 'email' and superseded_at is null", [liam!.id])) !== undefined, "Liam's override is still current");
  const deirdreNow = await one<{ email: string }>("select email from owner where id = $1", [deirdre!.id]);
  check(deirdreNow?.email === "deirdre.dunne.home@example.com", "a changed file email replaces the staff edit");
  check((await one("select 1 from field_override where owner_id = $1 and field = 'email' and superseded_at is not null", [deirdre!.id])) !== undefined, "Deirdre's override is superseded");

  // no duplicates
  const after = await ledgerCounts();
  check(after.client === before.client && after.development === before.development, "no new Clients or Developments");
  const dup = await testPool.query("select unit_id, owner_id from unit_ownership where ended_at is null group by 1, 2 having count(*) > 1");
  check(dup.rowCount === 0, "no duplicate current ownership");

  console.log("import-update: OK");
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
