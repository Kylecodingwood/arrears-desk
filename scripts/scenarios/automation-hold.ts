// Holds: do not contact, a pause, a deceased owner, a reply, nothing left to chase, or an active commitment that
// covers everything owed holds an enrollment with a reason; when it lifts, the enrollment carries on from the step
// it was at (nothing is sent while held, and nothing is repeated afterwards).

import { check, testPool } from "./_lib/db";
import { world } from "./_lib/automation";
import { freezeClock, importOriginal, one, ownerId, resetClock } from "./_lib/messaging";

async function main() {
  await importOriginal();
  const w = await world();
  const owners = await import("@/services/owners");
  const { svc, clientId } = w;
  const automationId = await w.liveAutomation();

  const monday = await freezeClock("2026-11-23T10:00:00Z");
  const tuesday = new Date("2026-11-24T09:00:00Z");

  /** Starts an owner, sends m1 (m2 then waits for tomorrow), applies `cause`, checks the hold, lifts it, checks the carry-on. */
  async function holdAndRelease(
    name: string, holdCode: string,
    cause: (owner: number) => Promise<void>, lift: (owner: number) => Promise<void>,
  ): Promise<void> {
    const owner = await ownerId(name);
    await freezeClock("2026-11-23T10:00:00Z");
    const id = await w.enroll(automationId, owner);
    await w.run(id, monday);
    let e = await w.enrollment(id);
    check(e.current_step_id === "m2" && (await w.autoMessages(owner)) === 1, `${holdCode}: first email sent, now at m2`);

    await freezeClock("2026-11-24T09:00:00Z");
    await cause(owner);
    e = await w.enrollment(id);
    check(e.status === "held" && e.hold_code === holdCode && e.current_step_id === "m2", `${holdCode}: held at m2: ${JSON.stringify(e)}`);
    const why = await one<{ hold_detail: string | null }>("select hold_detail from automation_enrollment where id = $1", [id]);
    check(why.hold_detail !== null && why.hold_detail.length > 0, `${holdCode}: a reason is stored`);
    check(
      (await testPool.query("select 1 from timeline_event where owner_id = $1 and type = 'enrollment.held'", [owner])).rowCount === 1,
      `${holdCode}: the hold is on the timeline`,
    );
    const before = w.calls.length;
    await w.run(id, tuesday);
    check(w.calls.length === before && (await w.autoMessages(owner)) === 1, `${holdCode}: nothing sent while held`);

    await lift(owner);
    e = await w.enrollment(id);
    check(e.status === "running" && e.hold_code === null && e.current_step_id === "m2", `${holdCode}: running again at m2: ${JSON.stringify(e)}`);
    await w.run(id, tuesday);
    e = await w.enrollment(id);
    check(e.current_step_id === "w" && (await w.autoMessages(owner, ["sent"])) === 2 && w.calls.length === before + 1, `${holdCode}: m2 sent once, now waiting: ${JSON.stringify(e)}`);
    await w.checkSlots(holdCode);
  }

  const reevaluate = async (owner: number) => { await svc.reevaluateOwner({ ownerId: owner }); };
  const receivablesOf = async (owner: number) =>
    (await testPool.query<{ id: string; outstanding_cents: string }>(
      `select r.id::text, r.outstanding_cents::text from receivable r join unit_ownership o on o.unit_id = r.unit_id
        where o.owner_id = $1 and o.ended_at is null and r.client_id = $2 order by r.id`, [owner, clientId])).rows;

  await holdAndRelease("Kevin Kinsella", "dnc",
    async (o) => { check((await owners.setDoNotContact({ ownerId: o, dnc: true, reason: "asked by phone" })).ok, "dnc set"); },
    async (o) => { check((await owners.setDoNotContact({ ownerId: o, dnc: false, reason: "mistake" })).ok, "dnc cleared"); await reevaluate(o); });

  await holdAndRelease("Ciarán O'Brien", "paused_staff",
    async (o) => { check((await owners.pauseAutomations({ ownerId: o, reason: "on holiday" })).ok, "paused"); },
    async (o) => { check((await owners.resumeAutomations({ ownerId: o })).ok, "resumed"); await reevaluate(o); });

  await holdAndRelease("Liam Gallagher", "paused_deceased",
    async (o) => {
      await testPool.query(
        `update owner set deceased = true, deceased_note = 'deceased', automation_paused = true, automation_paused_reason = 'deceased',
                automation_paused_at = now() where id = $1`, [o]);
      await reevaluate(o);
    },
    async (o) => {
      await testPool.query(
        `update owner set deceased = false, deceased_note = null, automation_paused = false, automation_paused_reason = null,
                automation_paused_at = null where id = $1`, [o]);
      await reevaluate(o);
    });

  await holdAndRelease("Tadhg Kavanagh", "stopped_by_reply",
    async (o) => {
      const at = new Date("2026-11-24T09:00:00Z");
      await testPool.query(
        `insert into inbound_email (provider_email_id, svix_id, from_address, to_addresses, received_at, match_result)
         values ('reply-t', 'svix-t', 't@example.com', '[]', $1, 'matched')`, [at]);
      const reply = await one<{ id: string }>(
        `insert into message (owner_id, direction, source, inbound_email_id, received_at, created_at)
         values ($1, 'inbound', 'reply', 'reply-t', $2, $2) returning id::text`, [o, at]);
      await testPool.query("update owner set stopped_by_reply_at = $2, stopped_by_reply_message_id = $3 where id = $1", [o, at, reply.id]);
      await reevaluate(o);
    },
    async (o) => { check((await owners.resumeAutomations({ ownerId: o })).ok, "resumed"); await reevaluate(o); });

  await holdAndRelease("Emer Power", "nothing_to_chase",
    async (o) => {
      await testPool.query(
        `update receivable set disputed = true, disputed_source = 'staff', disputed_reason = 'queried', disputed_changed_at = now()
          where id = any($1::bigint[])`, [(await receivablesOf(o)).map((r) => r.id)]);
      await reevaluate(o);
    },
    async (o) => {
      await testPool.query(
        `update receivable set disputed = false, disputed_source = null, disputed_reason = null, disputed_changed_at = null
          where id = any($1::bigint[])`, [(await receivablesOf(o)).map((r) => r.id)]);
      await reevaluate(o);
    });

  // An active commitment that covers everything owed holds; cancelling it releases.
  const commitmentFor = async (owner: number, receivables: Array<{ id: string; outstanding_cents: string }>) => {
    const total = receivables.reduce((n, r) => n + Number.parseInt(r.outstanding_cents, 10), 0);
    const c = await one<{ id: string }>(
      `insert into commitment (owner_id, client_id, kind, status, total_cents, recorded_at)
       values ($1, $2, 'single', 'active', $3, $4) returning id::text`, [owner, clientId, total, monday]);
    for (const r of receivables) {
      await testPool.query(
        `insert into commitment_receivable (commitment_id, receivable_id, client_id, commitment_status, outstanding_at_record_cents)
         values ($1, $2, $3, 'active', $4)`, [c.id, r.id, clientId, r.outstanding_cents]);
    }
    return c.id;
  };
  await holdAndRelease("Clodagh Brennan", "nothing_to_chase",
    async (o) => { await commitmentFor(o, await receivablesOf(o)); await reevaluate(o); },
    async (o) => {
      await testPool.query("update commitment set status = 'cancelled', ended_at = now(), cancel_reason = 'staff' where owner_id = $1", [o]);
      await reevaluate(o);
    });

  // ---- a commitment covering only part of what is owed does not hold
  const fiona = await ownerId("Fiona Tierney");
  await freezeClock("2026-11-24T09:00:00Z");
  const ef = await w.enroll(automationId, fiona);
  await w.run(ef, tuesday);
  const recs = await receivablesOf(fiona);
  check(recs.length === 2, "Fiona owes two receivables");
  await commitmentFor(fiona, [recs[0]]);
  const partial = await svc.reevaluateOwner({ ownerId: fiona });
  check(partial.held === 0 && (await w.enrollment(ef)).status === "running", "a commitment on one of two receivables leaves her chaseable");

  // ---- held from the start: nothing to chase (negative balance) at a second client
  const orla = await ownerId("Orla McCarthy");
  const liffey = Number.parseInt((await one<{ id: string }>("select id::text from client where name like 'Liffey%'", [])).id, 10);
  const joined = await svc.enrollOwners({ automationId, clientId: liffey, ownerIds: [orla], includeCoOwners: false });
  check(joined.ok && joined.value.held === 1, `held on joining: ${JSON.stringify(joined)}`);
  const eo = await w.enrollment(await w.enrollmentOf(automationId, orla));
  check(eo.status === "held" && eo.hold_code === "nothing_to_chase" && eo.current_step_id === "s", `Orla is held with a reason: ${JSON.stringify(eo)}`);
  const sentBefore = w.calls.length;
  await w.run(await w.enrollmentOf(automationId, orla), tuesday);
  check(w.calls.length === sentBefore, "and gets nothing");

  w.finish();
  await resetClock();
  console.log("automation-hold: ok");
  await testPool.end();
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
