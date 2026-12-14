// Recording and keeping commitments: the confirmation goes to everyone who can be emailed and takes no automated-email
// slot; a do-not-contact owner is recorded but not emailed; one active commitment per owner per client; a
// receivable is covered once; marking an instalment paid never touches what the file says is paid; completing a
// commitment stops the chase until the file confirms; an active commitment holds the enrollment.

import { check, testPool } from "./_lib/db";
import { world } from "./_lib/automation";
import { freezeClock, harbourClientId, importOriginal, ownerId, one } from "./_lib/messaging";

const count = async (sql: string, params: unknown[] = []): Promise<number> =>
  Number.parseInt((await one<{ n: string }>(`select count(*)::text as n from (${sql}) q`, params)).n, 10);

async function main() {
  await importOriginal();
  const w = await world();
  const clientId = await harbourClientId();
  await freezeClock("2026-11-23T10:00:00Z");
  const svc = await import("@/services/commitment");
  const owners = await import("@/services/owners");
  const balance = async (id: number) => {
    const page = await owners.getOwnerPage({ ownerId: id });
    check(page.ok && "owner" in page.value, "page loads");
    return page.value.clients.find((c) => c.clientId === clientId)!;
  };
  const rid = async (ref: string) => Number.parseInt((await one<{ id: string }>("select id::text from receivable where demand_ref = $1", [ref])).id, 10);
  const paidCents = async (ref: string) => Number.parseInt((await one<{ p: string }>("select paid_cents::text p from receivable where demand_ref = $1", [ref])).p, 10);

  // ---- 1. Fiona: a two-instalment plan covering everything she owes holds her enrollment; the email takes no slot
  const fiona = await ownerId("Fiona Tierney");
  const automationId = await w.liveAutomation();
  const enrollment = await w.enroll(automationId, fiona);
  const covers = [await rid("D-1266"), await rid("D-1259")];
  const tooMuch = await svc.recordCommitment({
    ownerId: fiona, clientId, receivableIds: covers, kind: "plan",
    instalments: [{ dueDate: "2026-11-30", amountCents: 70026 }, { dueDate: "2026-12-20", amountCents: 70025 }],
  });
  check(!tooMuch.ok && tooMuch.code === "plan_invalid", `one cent over the outstanding is refused: ${JSON.stringify(tooMuch)}`);
  check((await count("select 1 from commitment")) === 0, "a refused plan leaves nothing behind");
  const recorded = await svc.recordCommitment({
    ownerId: fiona, clientId, receivableIds: covers, kind: "plan",
    instalments: [{ dueDate: "2026-11-30", amountCents: 70025 }, { dueDate: "2026-12-20", amountCents: 70025 }],
  });
  check(recorded.ok, `recorded: ${JSON.stringify(recorded)}`);
  const fionaCommitment = recorded.value.commitmentId;
  check((await count("select 1 from message where owner_id = $1 and source = 'commitment_confirmation' and commitment_id = $2", [fiona, fionaCommitment])) === 1, "one confirmation email");
  check(w.calls.length === 1 && w.calls[0].to.includes("fiona"), `one email went out: ${w.calls.length}`);
  check((await count("select 1 from automation_daily_quota")) === 0, "the confirmation took no automated-email slot");
  const held = await w.enrollment(enrollment);
  check(held.status === "held" && held.hold_code === "nothing_to_chase", `active commitment holds the enrollment: ${JSON.stringify(held)}`);
  check((await balance(fiona)).chaseableCents === 0, "nothing left to chase for Fiona");
  const sameAgain = await svc.recordCommitment({
    ownerId: fiona, clientId, receivableIds: covers, kind: "single", instalments: [{ dueDate: "2026-12-01", amountCents: 140050 }],
  });
  check(!sameAgain.ok && sameAgain.code === "receivable_already_committed", `a covered receivable is refused: ${JSON.stringify(sameAgain)}`);

  // ---- 2. marking paid changes the instalment only; a second click is refused
  const first = await svc.markInstalmentPaid({ commitmentId: fionaCommitment, seq: 1 });
  check(first.ok && first.value.commitmentStatus === "active", `first instalment paid: ${JSON.stringify(first)}`);
  const twice = await svc.markInstalmentPaid({ commitmentId: fionaCommitment, seq: 1 });
  check(!twice.ok && twice.code === "not_due_or_missed", `a double click is refused: ${JSON.stringify(twice)}`);
  check((await paidCents("D-1266")) === 0 && (await paidCents("D-1259")) === 0, "receivable paid_cents is untouched by marking an instalment");
  const undone = await svc.undoInstalmentPaid({ commitmentId: fionaCommitment, seq: 1 });
  check(undone.ok, "undo works");
  check((await svc.markInstalmentPaid({ commitmentId: fionaCommitment, seq: 1 })).ok, "and it can be marked again");
  const done = await svc.markInstalmentPaid({ commitmentId: fionaCommitment, seq: 2 });
  check(done.ok && done.value.commitmentStatus === "completed", `all paid completes it: ${JSON.stringify(done)}`);
  check((await paidCents("D-1266")) === 0, "still untouched when completed");
  check((await balance(fiona)).chaseableCents === 0, "completed but the file has not confirmed: still not chased");
  const view = (await svc.listCommitments({ ownerId: fiona, clientNames: new Map([[clientId, "Harbour"]]) }))[0];
  check(view.status === "completed" && view.receivables.every((r) => r.awaitingFileConfirmation), "the page says it waits for the file");
  for (const type of ["commitment.recorded", "instalment.paid", "commitment.completed"]) {
    check((await count("select 1 from timeline_event where owner_id = $1 and type = $2", [fiona, type])) >= 1, `timeline has ${type}`);
  }

  // ---- 3. Eoin is do not contact: recorded, not emailed, and the timeline says why
  const eoin = await ownerId("Eoin Fitzgerald");
  const sent = w.calls.length;
  const dnc = await svc.recordCommitment({
    ownerId: eoin, clientId, receivableIds: [await rid("D-1084")], kind: "single", instalments: [{ dueDate: "2026-12-10", amountCents: 100000 }],
  });
  check(dnc.ok, `recorded for a do-not-contact owner: ${JSON.stringify(dnc)}`);
  check(w.calls.length === sent, "no email for a do-not-contact owner");
  check((await count("select 1 from message where owner_id = $1", [eoin])) === 0, "no message row either");
  const skipped = await one<{ detail: { reason: string } }>("select detail from timeline_event where owner_id = $1 and type = 'commitment.confirmation_skipped'", [eoin]);
  check(skipped.detail.reason === "dnc", `skip reason is dnc: ${JSON.stringify(skipped.detail)}`);

  // ---- 4. co-owners of one unit: both are written to, the one without an address is skipped, a receivable is covered once
  const niamh = await ownerId("Niamh Kelly");
  const emer = await ownerId("Emer O'Brien");
  const before = w.calls.length;
  const niamhPlan = await svc.recordCommitment({
    ownerId: niamh, clientId, receivableIds: [await rid("D-1028")], kind: "single", instalments: [{ dueDate: "2026-12-05", amountCents: 149575 }],
  });
  check(niamhPlan.ok, `Niamh records: ${JSON.stringify(niamhPlan)}`);
  check(w.calls.length === before + 1 && w.calls[before].to.includes("niamh"), "Niamh is emailed");
  check((await count("select 1 from timeline_event where owner_id = $1 and type = 'commitment.confirmation_skipped'", [emer])) === 1, "Emer has no email: skipped, with a timeline entry");
  const second = await svc.recordCommitment({
    ownerId: niamh, clientId, receivableIds: [await rid("D-1035")], kind: "single", instalments: [{ dueDate: "2026-12-05", amountCents: 30000 }],
  });
  check(!second.ok && second.code === "commitment_active_exists", `second active commitment for the same client: ${JSON.stringify(second)}`);
  const coOwner = await svc.recordCommitment({
    ownerId: emer, clientId, receivableIds: [await rid("D-1028")], kind: "single", instalments: [{ dueDate: "2026-12-05", amountCents: 149575 }],
  });
  check(!coOwner.ok && coOwner.code === "receivable_already_committed", `co-owner cannot cover the same receivable: ${JSON.stringify(coOwner)}`);

  // ---- 5. cancel, then record again
  const cancelled = await svc.cancelCommitment({ commitmentId: niamhPlan.value.commitmentId, reason: "changed her mind" });
  check(cancelled.ok, "cancelled");
  const again = await svc.recordCommitment({
    ownerId: niamh, clientId, receivableIds: [await rid("D-1035")], kind: "single", instalments: [{ dueDate: "2026-12-05", amountCents: 30000 }],
  });
  check(again.ok, `after cancelling a new one can be recorded: ${JSON.stringify(again)}`);
  check((await count("select 1 from message where source = 'commitment_confirmation' and commitment_id = $1", [niamhPlan.value.commitmentId])) === 1, "history kept");

  await testPool.end();
  console.log("commitment: ok");
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
