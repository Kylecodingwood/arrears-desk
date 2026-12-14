// One automated email per owner per Irish day: two automations reaching a Send on the same day send one and push
// the other to the next allowed day at 08:00; a failed send gives its slot back. Throughout, the automated emails that
// are sending or sent are exactly the daily slots taken.

import { check, testPool } from "./_lib/db";
import { world } from "./_lib/automation";
import { freezeClock, importOriginal, ownerId, resetClock } from "./_lib/messaging";

async function main() {
  await importOriginal();
  const w = await world();
  const a = await w.liveAutomation("Chase A");
  const b = await w.liveAutomation("Chase B");

  // ---- Monday: A sends, B waits for Tuesday
  const ciaran = await ownerId("Ciarán O'Brien");
  const monday = await freezeClock("2026-11-23T10:00:00Z");
  const ea = await w.enroll(a, ciaran);
  const eb = await w.enroll(b, ciaran);
  await w.run(ea, monday);
  await w.checkSlots("after A");
  await w.run(eb, monday);
  await w.checkSlots("after B");
  check(w.calls.length === 1 && (await w.autoMessages(ciaran)) === 1, `one email, not two: ${w.calls.length}`);
  let e = await w.enrollment(eb);
  check(e.status === "running" && e.current_step_id === "m1" && e.defer_code === "daily_cap", `B waits on the cap: ${JSON.stringify(e)}`);
  check(e.next_run_at?.toISOString() === "2026-11-24T08:00:00.000Z", `B is due Tuesday 08:00: ${e.next_run_at?.toISOString()}`);
  check((await w.enrollment(ea)).current_step_id === "m2", "A went on");
  // The message B did not send leaves nothing behind.
  check((await testPool.query("select 1 from message where enrollment_id = $1", [eb])).rowCount === 0, "no message was made for B");

  // ---- a Saturday cap defers over Sunday to Monday
  const colm = await ownerId("Colm Keane");
  const sat = await freezeClock("2026-11-28T10:00:00Z");
  const sa = await w.enroll(a, colm);
  const sb = await w.enroll(b, colm);
  await w.run(sa, sat);
  await w.run(sb, sat);
  e = await w.enrollment(sb);
  check(e.defer_code === "daily_cap" && e.next_run_at?.toISOString() === "2026-11-30T08:00:00.000Z", `Saturday's cap waits until Monday 08:00: ${JSON.stringify(e)}`);
  await w.checkSlots("after Saturday");

  // ---- the next day B is let through
  const tuesday = await freezeClock("2026-11-24T08:00:00Z");
  await w.run(eb, tuesday);
  check((await w.enrollment(eb)).current_step_id === "m2", "B sent the next morning");
  await w.checkSlots("after B's own day");
  check((await w.autoMessages(ciaran, ["sent"])) === 2, "A on Monday and B on Tuesday: one a day");

  // ---- a failed send gives the slot back, and the day is free again for the other automation
  const kevin = await ownerId("Kevin Kinsella");
  const wed = await freezeClock("2026-11-25T10:00:00Z");
  const ka = await w.enroll(a, kevin);
  const kb = await w.enroll(b, kevin);
  w.script(["permanent"]);
  await w.run(ka, wed);
  check((await w.enrollment(ka)).status === "failed", "A failed");
  check((await testPool.query("select 1 from automation_daily_quota where owner_id = $1", [kevin])).rowCount === 0, "the failed email's slot was deleted");
  check((await w.autoMessages(kevin, ["failed"])) === 1, "one failed email");
  await w.checkSlots("after the failure");
  await w.run(kb, wed);
  check((await w.autoMessages(kevin, ["sent"])) === 1 && (await w.enrollment(kb)).current_step_id === "m2", "B can use the freed day");
  await w.checkSlots("after B took the freed day");

  // ---- A is retried the same day: the slot is taken, so it waits
  check((await w.svc.retryEnrollment({ enrollmentId: ka })).ok, "retry accepted");
  await w.run(ka, wed);
  e = await w.enrollment(ka);
  check(e.status === "running" && e.defer_code === "daily_cap", `the retry waits for tomorrow: ${JSON.stringify(e)}`);
  await w.checkSlots("after the refused retry");
  check((await w.autoMessages(kevin)) === 2, "no extra message");
  const thu = await freezeClock("2026-11-26T09:00:00Z");
  await w.run(ka, thu);
  check((await w.enrollment(ka)).current_step_id === "m2" && (await w.autoMessages(kevin, ["sent"])) === 2, "the retry sent the same message next day");
  check((await w.autoMessages(kevin)) === 2, "still two messages in all (the failed one was reused)");
  await w.checkSlots("at the end");

  w.finish();
  await resetClock();
  console.log("automation-quota: ok");
  await testPool.end();
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
