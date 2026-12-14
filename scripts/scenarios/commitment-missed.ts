// An instalment unpaid 3 days after its date is missed from 00:00 (Irish time) on the fourth day, and its commitment
// is broken; a paid one is not; the receivables can be chased again.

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
  const fiona = await ownerId("Fiona Tierney");
  const rid = async (ref: string) => Number.parseInt((await one<{ id: string }>("select id::text from receivable where demand_ref = $1", [ref])).id, 10);
  const chaseable = async () => {
    const page = await owners.getOwnerPage({ ownerId: fiona });
    check(page.ok && "owner" in page.value, "page loads");
    return page.value.clients.find((c) => c.clientId === clientId)!.chaseableCents;
  };

  const recorded = await svc.recordCommitment({
    ownerId: fiona, clientId, receivableIds: [await rid("D-1266"), await rid("D-1259")], kind: "plan",
    instalments: [{ dueDate: "2026-11-30", amountCents: 70025 }, { dueDate: "2026-12-20", amountCents: 70025 }],
  });
  check(recorded.ok, `recorded: ${JSON.stringify(recorded)}`);
  const id = recorded.value.commitmentId;
  check((await chaseable()) === 0, "covered while active");
  const state = () => one<{ cs: string; i1: string; i2: string }>(
    `select c.status cs, (select status from instalment where commitment_id = c.id and seq = 1) i1,
            (select status from instalment where commitment_id = c.id and seq = 2) i2 from commitment c where c.id = $1`, [id]);

  // 30 Nov plus 3 days is 3 Dec: still fine at the end of 3 Dec, missed from 4 Dec 00:00 (Irish time is UTC in winter)
  const early = await freezeClock("2026-12-03T23:59:00Z");
  let swept = await svc.sweepMissed({ t: early, limit: 50 });
  check(swept.missed === 0 && swept.broken === 0, `nothing at 23:59 on the third day: ${JSON.stringify(swept)}`);
  check((await state()).cs === "active", "still active");
  const at = await freezeClock("2026-12-04T00:00:00Z");
  swept = await svc.sweepMissed({ t: at, limit: 50 });
  check(swept.missed === 1 && swept.broken === 1, `missed at 00:00 on the fourth day: ${JSON.stringify(swept)}`);
  const after = await state();
  check(after.cs === "broken" && after.i1 === "missed" && after.i2 === "due", `broken, instalment 1 missed, 2 untouched: ${JSON.stringify(after)}`);
  for (const type of ["instalment.missed", "commitment.broken"]) {
    check((await count("select 1 from timeline_event where owner_id = $1 and type = $2", [fiona, type])) === 1, `timeline has ${type}`);
  }
  check((await chaseable()) === 140050, "broken: the receivables can be chased again");
  const again = await svc.sweepMissed({ t: at, limit: 50 });
  check(again.missed === 0 && again.broken === 0, "a second sweep changes nothing");
  const late = await svc.markInstalmentPaid({ commitmentId: id, seq: 1 });
  check(late.ok && late.value.commitmentStatus === "broken", `a late payment is recorded but the commitment stays broken: ${JSON.stringify(late)}`);

  // a new commitment is allowed once the old one is broken
  const next = await svc.recordCommitment({
    ownerId: fiona, clientId, receivableIds: [await rid("D-1266")], kind: "single", instalments: [{ dueDate: "2026-12-30", amountCents: 25000 }],
  });
  check(next.ok, `a broken commitment does not block a new one: ${JSON.stringify(next)}`);
  w.finish();
  await testPool.end();
  console.log("commitment-missed: ok");
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
