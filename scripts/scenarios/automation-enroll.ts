// Joining an automation: joint owners join together under one group id; an owner already in it is skipped with a
// reason; a merged owner, someone with no unit at the client, or an automation that is not live cannot be joined.

import { check, resetDb, testPool } from "./_lib/db";
import { fileText, ORIGINAL, runImport } from "./_lib/import";
import { world } from "./_lib/automation";
import { ownerId } from "./_lib/messaging";

const decide = (item: { kind: string }) =>
  item.kind === "unit_owner_conflict" ? { ownerNameKey: "aoife byrne" }
    : item.kind === "contact_conflict" ? { value: "una.daly17@example.com" } : undefined;

async function main() {
  // Two Aoife Byrnes first, then merged by a later import, so one Owner is merged away.
  await resetDb();
  const content = fileText(ORIGINAL);
  const first = await runImport(content, { decide, merges: { "declan kennedy": "distinct" } });
  check(first.commit?.ok, "first import");
  const second = await runImport(content, { decide, merges: { "aoife byrne": "merge" } });
  check(second.commit?.ok, "merge import");

  const w = await world();
  const { svc, clientId } = w;
  const automationId = await w.liveAutomation();
  const groupOf = async (automation: number, owner: number) =>
    (await testPool.query<{ join_group_id: string | null }>(
      "select join_group_id from automation_enrollment where automation_id = $1 and owner_id = $2", [automation, owner])).rows[0]?.join_group_id ?? null;

  // ---- joint owners (Emer O'Brien and Niamh Kelly share a unit) join together
  const niamh = await ownerId("Niamh Kelly");
  const emer = await ownerId("Emer O'Brien");
  const plan = await svc.previewEnrollment({ automationId, clientId, ownerIds: [niamh] });
  check(plan.ok && plan.value.willJoin.length === 2 && plan.value.coOwnersAdded.map((o) => o.ownerId).join() === String(emer), `preview adds the co-owner: ${JSON.stringify(plan)}`);
  const joined = await svc.enrollOwners({ automationId, clientId, ownerIds: [niamh] });
  check(joined.ok && joined.value.enrolled.length === 2 && joined.value.skipped.length === 0, `both joined: ${JSON.stringify(joined)}`);
  const g = await groupOf(automationId, niamh);
  check(g !== null && g === (await groupOf(automationId, emer)), "co-owners share one join_group_id");
  const e = await w.enrollment(await w.enrollmentOf(automationId, emer));
  check(e.status === "held" && e.hold_code === "no_usable_email", `the co-owner with no email is held with a reason: ${JSON.stringify(e)}`);
  check(joined.value.held === 1, "one joined held");

  // ---- already in: skipped, with a reason
  const again = await svc.enrollOwners({ automationId, clientId, ownerIds: [niamh] });
  check(again.ok && again.value.enrolled.length === 0, "nobody new");
  check(again.value.skipped.length === 2 && again.value.skipped.every((s) => s.code === "already_enrolled" && s.reason.length > 0), `both skipped as already in: ${JSON.stringify(again)}`);
  check(
    (await testPool.query("select 1 from automation_enrollment where automation_id = $1 and owner_id = any($2)", [automationId, [niamh, emer]])).rowCount === 2,
    "no second enrollment was made",
  );

  // ---- a different join gets a different group; co-owners can be left out
  const siobhan = await ownerId("Siobhán Walsh");
  const liffey = Number.parseInt((await testPool.query<{ id: string }>("select id::text from client where name like 'Liffey%'")).rows[0].id, 10);
  const alone = await svc.enrollOwners({ automationId, clientId: liffey, ownerIds: [siobhan], includeCoOwners: false });
  check(alone.ok && alone.value.enrolled.length === 1, "joined alone");
  const g2 = await groupOf(automationId, siobhan);
  check(g2 !== null && g2 !== g, "a separate join has its own group id");

  // ---- merged owner, owner with no unit at the client
  const gone = (await testPool.query<{ id: string }>("select id::text from owner where merged_into_owner_id is not null")).rows;
  check(gone.length === 1, "one merged-away owner");
  const merged = await svc.enrollOwners({ automationId, clientId: liffey, ownerIds: [Number.parseInt(gone[0].id, 10)], includeCoOwners: false });
  check(merged.ok && merged.value.enrolled.length === 0 && merged.value.skipped[0]?.code === "merged", `merged owner cannot join: ${JSON.stringify(merged)}`);
  const darragh = await ownerId("Darragh Doyle"); // Liffey only
  const elsewhere = await svc.enrollOwners({ automationId, clientId, ownerIds: [darragh], includeCoOwners: false });
  check(elsewhere.ok && elsewhere.value.enrolled.length === 0 && elsewhere.value.skipped[0]?.code === "not_in_client", "an owner with no unit here cannot join");

  // ---- automations that are not live
  const draft = await svc.createDraft({ name: "Not yet" });
  check(draft.ok, "draft");
  const kevin = await ownerId("Kevin Kinsella");
  const toDraft = await svc.enrollOwners({ automationId: draft.value.automationId, clientId, ownerIds: [kevin] });
  check(!toDraft.ok && toDraft.code === "not_live", "a draft cannot be joined");
  const stoppedId = await w.liveAutomation("Old");
  check((await svc.stopAutomation({ automationId: stoppedId })).ok, "stopped");
  const toStopped = await svc.enrollOwners({ automationId: stoppedId, clientId, ownerIds: [kevin] });
  check(!toStopped.ok && toStopped.code === "not_live", "a stopped automation cannot be joined");
  const missing = await svc.enrollOwners({ automationId: 99999, clientId, ownerIds: [kevin] });
  check(!missing.ok && missing.code === "not_found", "an unknown automation is refused");
  check((await testPool.query("select 1 from automation_enrollment where owner_id = $1", [kevin])).rowCount === 0, "nothing was written for the refused joins");

  w.finish();
  console.log("automation-enroll: ok");
  await testPool.end();
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
