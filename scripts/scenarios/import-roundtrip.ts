// Importing the original, the update, the original and the update again
// (rule 3, bug B2): people whose ownership was ended by one file and who come
// back in the next are the same Owner, not new ones. Their ended ownership on
// that Unit is reopened, so neither Owners nor ownerships grow after the round
// trip. Matching is by Unit and name, never by email (rule 2).

import { check, resetDb, testPool } from "./_lib/db";
import { count, fileText, ORIGINAL, runImport, UPDATE } from "./_lib/import";

const decide = (item: { kind: string }) =>
  item.kind === "unit_owner_conflict" ? { ownerNameKey: "aoife byrne" }
    : item.kind === "contact_conflict" ? { value: "una.daly17@example.com" }
      : item.kind === "missing_unit" ? "archive" : undefined;

async function step(path: string, label: string, first = false) {
  const r = await runImport(fileText(path), {
    fileName: label,
    decide,
    merges: first ? { "aoife byrne": "merge", "declan kennedy": "distinct" } : {},
  });
  check(r.commit?.ok, `${label} commits: ${JSON.stringify(r.commit)}`);
  return {
    owners: await count("owner"),
    ownerships: await count("unit_ownership"),
    summary: r.commit.ok ? r.commit.value.summary : null,
  };
}

async function namedOwners(nameKey: string): Promise<number> {
  const { rowCount } = await testPool.query("select 1 from owner where name_key = $1", [nameKey]);
  return rowCount ?? 0;
}

async function currentOnN04(): Promise<string[]> {
  const { rows } = await testPool.query<{ name_key: string }>(
    `select w.name_key from unit_ownership o join owner w on w.id = o.owner_id join unit u on u.id = o.unit_id
      where u.unit_ref = 'RI-N04' and o.ended_at is null order by w.name_key`,
  );
  return rows.map((r) => r.name_key);
}

async function main() {
  await resetDb();

  const a = await step(ORIGINAL, "1-original.csv", true);
  check((await currentOnN04()).join() === "cathal lynch", "after 1: Cathal owns RI-N04");

  const b = await step(UPDATE, "2-update.csv");
  check(b.owners > a.owners, `after 2: the update brings new Owners, got ${a.owners} -> ${b.owners}`);
  check((await namedOwners("cathal lynch")) === 1 && (await namedOwners("ruth delaney")) === 1, "after 2: one Cathal, one Ruth");
  check((await currentOnN04()).join() === "ruth delaney", "after 2: Ruth owns RI-N04");
  const cathalEnded = await testPool.query<{ id: string }>(
    `select o.id::text from unit_ownership o join owner w on w.id = o.owner_id
      where w.name_key = 'cathal lynch' and o.ended_at is not null`,
  );
  check(cathalEnded.rowCount === 1, "after 2: Cathal's ownership is ended");

  const c = await step(ORIGINAL, "3-original.csv");
  check(c.summary?.ownersCreated === 0, `after 3: no Owner created, got ${c.summary?.ownersCreated}`);
  check(c.owners === b.owners, `after 3: Owner count stays ${b.owners}, got ${c.owners}`);
  check(c.ownerships === b.ownerships, `after 3: ownership rows stay ${b.ownerships}, got ${c.ownerships}`);
  check((await currentOnN04()).join() === "cathal lynch", "after 3: Cathal owns RI-N04 again");
  const reopened = await testPool.query("select 1 from unit_ownership where id = $1 and ended_at is null", [cathalEnded.rows[0].id]);
  check(reopened.rowCount === 1, "after 3: Cathal's ended ownership is the one reopened");

  const d = await step(UPDATE, "4-update.csv");
  check(d.summary?.ownersCreated === 0, `after 4: no Owner created, got ${d.summary?.ownersCreated}`);
  check(d.owners === b.owners, `after 4: Owner count stays ${b.owners}, got ${d.owners}`);
  check(d.ownerships === b.ownerships, `after 4: ownership rows stay ${b.ownerships}, got ${d.ownerships}`);
  check((await currentOnN04()).join() === "ruth delaney", "after 4: Ruth owns RI-N04 again");

  check((await namedOwners("cathal lynch")) === 1, "one Cathal Lynch");
  check((await namedOwners("ruth delaney")) === 1, "one Ruth Delaney");
  const dup = await testPool.query("select unit_id, owner_id from unit_ownership where ended_at is null group by 1, 2 having count(*) > 1");
  check(dup.rowCount === 0, "no duplicate current ownership");

  console.log("import-roundtrip: OK");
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
