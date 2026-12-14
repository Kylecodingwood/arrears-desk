// Staff flags and edits from the Owner page: do not contact, pause, resume,
// dispute and contact details each write the timeline; a deceased Owner cannot
// be resumed; a staff edit survives importing the same file again.

import { check, resetDb, testPool } from "./_lib/db";
import { fileText, ORIGINAL, runImport } from "./_lib/import";

const decide = (item: { kind: string }) =>
  item.kind === "unit_owner_conflict" ? { ownerNameKey: "aoife byrne" }
    : item.kind === "contact_conflict" ? { value: "una.daly17@example.com" } : undefined;
const merges = { "aoife byrne": "merge", "declan kennedy": "distinct" } as const;

async function ownerId(name: string): Promise<number> {
  const { rows } = await testPool.query<{ id: string }>("select id::text from owner where display_name = $1", [name]);
  check(rows.length === 1, `one Owner called ${name}`);
  return Number.parseInt(rows[0].id, 10);
}
async function events(owner: number, type: string): Promise<number> {
  const { rows } = await testPool.query("select 1 from timeline_event where owner_id = $1 and type = $2", [owner, type]);
  return rows.length;
}
async function row<T>(sql: string, params: unknown[]): Promise<T> {
  const { rows } = await testPool.query(sql, params);
  return rows[0] as T;
}

async function main() {
  await resetDb();
  const content = fileText(ORIGINAL);
  const first = await runImport(content, { fileName: "original.csv", decide, merges });
  check(first.commit?.ok, `import commits: ${JSON.stringify(first.commit)}`);
  const svc = await import("@/services/owners");

  // ---- Orla McCarthy: the balance is negative on the Owner page and she is not chaseable
  const orla = await ownerId("Orla McCarthy");
  const page = await svc.getOwnerPage({ ownerId: orla });
  check(page.ok && "owner" in page.value, "Orla's page loads");
  const liffey = page.value.clients.find((c) => c.clientName.startsWith("Liffey"));
  check(liffey && liffey.balanceCents === -24500, `Orla's Liffey balance is -245.00, got ${liffey?.balanceCents}`);
  check(liffey.chaseableCents <= 0, "nothing to chase for Orla");

  // ---- do not contact: the note-based flag is on; staff clear it, then set it again
  const eoin = await ownerId("Eoin Fitzgerald");
  check((await row<{ dnc: boolean }>("select dnc from owner where id = $1", [eoin])).dnc, "Eoin starts do-not-contact from the note");
  const noReason = await svc.setDoNotContact({ ownerId: eoin, dnc: true, reason: "x" });
  check(noReason.ok && noReason.value.heldEnrollments === 0, "setting an already-set flag changes nothing");
  check((await events(eoin, "owner.dnc_set")) === 0, "no event for a no-op");

  const cleared = await svc.setDoNotContact({ ownerId: eoin, dnc: false, reason: "solicitor confirmed OK" });
  check(cleared.ok && !cleared.value.owner.dnc, "DNC cleared");
  check((await events(eoin, "owner.dnc_cleared")) === 1, "clearing is on the timeline");
  const ov = await row<{ staff_value: boolean; file_value: string | null }>(
    "select staff_value, file_value from field_override where owner_id = $1 and field = 'dnc' and superseded_at is null", [eoin]);
  check(ov.staff_value === false && ov.file_value !== null, "the override remembers the file's note");

  // importing the same file again does not put the flag back (note unchanged)
  const again = await runImport(content, { fileName: "again.csv", decide, merges: {} });
  check(again.commit?.ok, `re-import commits: ${JSON.stringify(again.commit)}`);
  check(!(await row<{ dnc: boolean }>("select dnc from owner where id = $1", [eoin])).dnc, "Eoin stays cleared after re-import");

  const kevin = await ownerId("Kevin Kinsella");
  const needReason = await svc.setDoNotContact({ ownerId: kevin, dnc: true, reason: "  " });
  check(!needReason.ok && needReason.code === "reason_required", "a reason is required to set do-not-contact");
  const set = await svc.setDoNotContact({ ownerId: kevin, dnc: true, reason: "asked by phone" });
  check(set.ok && set.value.owner.dnc, "DNC set");
  check((await events(kevin, "owner.dnc_set")) === 1, "setting is on the timeline");
  check((await row<{ dnc_source: string; dnc_reason: string }>("select dnc_source, dnc_reason from owner where id = $1", [kevin])).dnc_source === "staff", "source is staff");

  // ---- pause and resume
  const paused = await svc.pauseAutomations({ ownerId: kevin, reason: "on holiday" });
  check(paused.ok && paused.value.owner.automationPaused, "paused");
  check((await events(kevin, "owner.paused")) === 1, "pause on the timeline");
  const pausedAgain = await svc.pauseAutomations({ ownerId: kevin, reason: "again" });
  check(pausedAgain.ok && (await events(kevin, "owner.paused")) === 1, "pausing twice writes one event");
  const resumed = await svc.resumeAutomations({ ownerId: kevin });
  check(resumed.ok && !resumed.value.owner.automationPaused, "resumed");
  check((await events(kevin, "owner.resumed")) === 1, "resume on the timeline");

  // a reply stop is lifted by resume too
  await testPool.query(
    `insert into inbound_email (provider_email_id, svix_id, from_address, to_addresses, subject, received_at, match_result)
     values ('em_1', 'sv_1', 'kevin@example.com', '[]', 'Re: hello', '2026-10-01T10:00:00Z', 'matched')`);
  const msg = await testPool.query<{ id: string }>(
    `insert into message (owner_id, direction, source, subject, body_text, inbound_email_id, received_at, created_at)
     values ($1, 'inbound', 'reply', 'Re: hello', 'thanks', 'em_1', '2026-10-01T10:00:00Z', '2026-10-01T10:00:00Z') returning id::text`, [kevin]);
  await testPool.query("update owner set stopped_by_reply_at = now(), stopped_by_reply_message_id = $2 where id = $1", [kevin, msg.rows[0].id]);
  const listed = await svc.listOwners({ sort: "last_reply" });
  check(listed.ok && listed.value[0].name === "Kevin Kinsella" && listed.value[0].lastReplyAt !== null, "the list shows the last reply and sorts by it");
  const lifted = await svc.resumeAutomations({ ownerId: kevin });
  check(lifted.ok && lifted.value.owner.stoppedByReplyAt === null, "resume clears the stop after a reply");

  // ---- deceased: resume is refused
  const roisin = await ownerId("Róisín Ní Bhriain");
  const deceased = await row<{ deceased: boolean; automation_paused: boolean }>("select deceased, automation_paused from owner where id = $1", [roisin]);
  check(deceased.deceased && deceased.automation_paused, "Róisín is deceased and paused from the note");
  const refused = await svc.resumeAutomations({ ownerId: roisin });
  check(!refused.ok && refused.code === "owner_deceased", "resume is refused for a deceased Owner");
  check((await row<{ automation_paused: boolean }>("select automation_paused from owner where id = $1", [roisin])).automation_paused, "still paused");

  // ---- dispute: set and clear on a Receivable
  const d1091 = await row<{ id: string; disputed: boolean }>("select id::text, disputed from receivable where demand_ref = 'D-1091'", []);
  check(d1091.disputed, "D-1091 starts disputed from the note");
  const rid = Number.parseInt(d1091.id, 10);
  const undisputed = await svc.setDisputed({ receivableId: rid, disputed: false, reason: "engineer reported" });
  check(undisputed.ok && !undisputed.value.receivable.disputed, "dispute cleared");
  check((await events(roisin, "owner.disputed_cleared")) === 1, "clearing a dispute is on the timeline");
  const reimport = await runImport(content, { fileName: "again2.csv", decide, merges: {} });
  check(reimport.commit?.ok, "re-import commits");
  check(!(await row<{ disputed: boolean }>("select disputed from receivable where id = $1", [rid])).disputed, "D-1091 stays undisputed after re-import");
  const redo = await svc.setDisputed({ receivableId: rid, disputed: true, reason: "" });
  check(!redo.ok && redo.code === "reason_required", "a dispute needs a reason");
  const redo2 = await svc.setDisputed({ receivableId: rid, disputed: true, reason: "reopened" });
  check(redo2.ok && redo2.value.receivable.disputedSource === "staff", "dispute set by staff");
  check((await events(roisin, "owner.disputed_set")) === 1, "setting a dispute is on the timeline");

  // ---- contact details: an override is written, and the file does not undo it
  const liam = await ownerId("Liam Gallagher");
  const bad = await svc.updateContact({ ownerId: liam, field: "email", value: "nope" });
  check(!bad.ok && bad.code === "invalid_email", "an invalid email is refused");
  const edit = await svc.updateContact({ ownerId: liam, field: "email", value: "Liam.New@Example.ie" });
  check(edit.ok && edit.value.owner.email === "liam.new@example.ie", "email updated and normalised");
  check((await events(liam, "owner.contact_edited")) === 1, "edit on the timeline");
  const lov = await row<{ staff_value: string; file_value: string }>(
    "select staff_value, file_value from field_override where owner_id = $1 and field = 'email' and superseded_at is null", [liam]);
  check(lov.staff_value === "liam.new@example.ie" && lov.file_value === "liam.gallagher26@example.com", `override ${JSON.stringify(lov)}`);
  const same = await svc.updateContact({ ownerId: liam, field: "email", value: "liam.new@example.ie" });
  check(same.ok && (await events(liam, "owner.contact_edited")) === 1, "saving the same value writes nothing");
  const third = await runImport(content, { fileName: "again3.csv", decide, merges: {} });
  check(third.commit?.ok, "re-import commits");
  check((await row<{ email: string }>("select email from owner where id = $1", [liam])).email === "liam.new@example.ie", "the edit survives the same file");

  // an edit does not become a second override: it is updated in place
  await svc.updateContact({ ownerId: liam, field: "email", value: "liam.newer@example.ie" });
  const count = await testPool.query("select 1 from field_override where owner_id = $1 and field = 'email' and superseded_at is null", [liam]);
  check(count.rowCount === 1, "one live override per field");

  // ---- the list
  const list = await svc.listOwners({ sort: "balance", filter: ["dnc"] });
  check(list.ok && list.value.some((o) => o.name === "Kevin Kinsella") && !list.value.some((o) => o.name === "Eoin Fitzgerald"), "the DNC filter finds Kevin, not Eoin");
  const all = await svc.listOwners({ sort: "balance" });
  check(all.ok, "list loads");
  const names = all.value.map((o) => o.name);
  check(names.indexOf("Orla McCarthy") > names.indexOf("Emer Power"), "Orla sorts below an Owner with a positive balance");

  console.log("owner-flags: OK");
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
