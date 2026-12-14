// seed:demo never guesses: on the sample files, Úna Daly's two emails (one of them Liam Gallagher's)
// end in "Use none", so she has no email and is listed under no usable email. Nobody is merged either
// (rule 2): Declan Kennedy stays two Owners with his merge suggestion pending, and Aoife Byrne, whose
// RI-N06 rows are skipped as a unit owner conflict, is one Owner on RI-S05 with nothing merged.

import { check, resetDb, testPool } from "./_lib/db";

async function main() {
  await resetDb();
  const { seedDemo } = await import("../seed-demo-lib");
  const files = await seedDemo();

  const { rows } = await testPool.query<{ email: string | null }>(
    "select email from owner where display_name = $1", ["Úna Daly"],
  );
  check(rows.length === 1, `one Úna Daly: ${JSON.stringify(rows)}`);
  check(rows[0].email !== "liam.gallagher26@example.com", "Úna Daly does not get Liam Gallagher's email");
  check(rows[0].email === null, `Úna Daly has no email: ${JSON.stringify(rows[0])}`);

  const original = files[0];
  check(!original.skipped, "the original file was imported");
  if (!original.skipped) {
    check(original.preview.noUsableEmail.some((o) => o.name === "Úna Daly"), "Úna Daly is listed under no usable email");
  }
  for (const f of files) {
    if (f.skipped) continue;
    const una = f.preview.decisionsRequired.find((d) => d.kind === "contact_conflict" && d.subjectKey.includes("|una daly|email"));
    check(una !== undefined, `${f.name}: Úna Daly's email is a decision`);
    check(JSON.stringify(una!.choice) === JSON.stringify({ value: null }) && !una!.inferred, `${f.name}: answered Use none, not a guess`);
    check(una!.subject === "Liffey Block Management Ltd / RI-N05 / Úna Daly / email", `${f.name}: title as written: ${una!.subject}`);
  }

  const ownersNamed = async (nameKey: string) =>
    (await testPool.query<{ unit_ref: string }>(
      `select u.unit_ref from owner o
         join unit_ownership uo on uo.owner_id = o.id
         join unit u on u.id = uo.unit_id
        where o.name_key = $1 order by u.unit_ref`, [nameKey])).rows.map((r) => r.unit_ref);
  const pending = async (nameKey: string) =>
    (await testPool.query<{ decision: string }>("select decision from merge_suggestion where name_key = $1", [nameKey])).rows;

  const declan = await ownersNamed("declan kennedy");
  check(JSON.stringify(declan) === JSON.stringify(["MI-106", "RI-S04"]), `Declan Kennedy is still two Owners: ${JSON.stringify(declan)}`);
  const declanMerge = await pending("declan kennedy");
  check(declanMerge.length === 1 && declanMerge[0].decision === "pending", `Declan Kennedy's merge waits for staff: ${JSON.stringify(declanMerge)}`);
  for (const f of files) {
    if (f.skipped) continue;
    check(f.preview.mergeSuggestions.some((g) => g.nameKey === "declan kennedy"), `${f.name}: Declan Kennedy's merge is still open in the preview`);
  }

  const aoife = await ownersNamed("aoife byrne");
  check(JSON.stringify(aoife) === JSON.stringify(["RI-S05"]), `Aoife Byrne is one Owner on RI-S05: ${JSON.stringify(aoife)}`);
  const n06 = await testPool.query("select 1 from receivable where demand_ref = any($1)", [["D-1301", "D-1308", "D-1315"]]);
  check(n06.rows.length === 0, "RI-N06 rows were skipped (unit owner conflict)");
  check((await pending("aoife byrne")).every((r) => r.decision === "pending"), "Aoife Byrne's merge suggestion was not decided");

  const decided = await testPool.query<{ n: string }>("select count(*)::text as n from merge_suggestion where decision <> 'pending'");
  check(decided.rows[0].n === "0", `seed decided no merge suggestion: ${decided.rows[0].n}`);
  const merged = await testPool.query<{ n: string }>("select count(*)::text as n from owner where merged_into_owner_id is not null");
  check(merged.rows[0].n === "0", `seed merged no owner: ${merged.rows[0].n}`);

  console.log("seed-demo: OK");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    const { pool } = await import("@/lib/db");
    await pool.end();
    await testPool.end();
  });
