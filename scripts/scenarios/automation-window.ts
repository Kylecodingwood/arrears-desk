// The sending window (Mon-Sat 08:00 to before 20:00 Irish time): a Send reached at Saturday 20:00 waits for
// Monday 08:00 and goes out once the clock gets there; one a minute earlier goes at once.

import { check, testPool } from "./_lib/db";
import { world } from "./_lib/automation";
import { freezeClock, importOriginal, ownerId, resetClock } from "./_lib/messaging";

async function main() {
  await importOriginal();
  const w = await world();
  const scheduler = await import("@/services/scheduler");
  const automationId = await w.liveAutomation();

  // ---- Saturday 19:59: still inside the window
  const early = await ownerId("Colm Keane");
  const sat1959 = await freezeClock("2026-11-28T19:59:00Z");
  const eEarly = await w.enroll(automationId, early);
  await w.run(eEarly, sat1959);
  check(w.calls.length === 1 && (await w.enrollment(eEarly)).current_step_id === "m2", "19:59 Saturday goes out");

  // ---- Saturday 20:00: the window has closed
  const late = await ownerId("Kevin Kinsella");
  const sat2000 = await freezeClock("2026-11-28T20:00:00Z");
  const eLate = await w.enroll(automationId, late);
  w.calls.length = 0;
  await w.run(eLate, sat2000);
  let e = await w.enrollment(eLate);
  check(w.calls.length === 0 && (await w.autoMessages(late)) === 0, "nothing goes out at 20:00 Saturday");
  check(e.status === "running" && e.current_step_id === "m1" && e.defer_code === "outside_window", `deferred for the window: ${JSON.stringify(e)}`);
  check(e.next_run_at?.toISOString() === "2026-11-30T08:00:00.000Z", `due Monday 08:00: ${e.next_run_at?.toISOString()}`);
  await w.checkSlots("after the deferral");

  // ---- a tick on Sunday and at 07:59 Monday does nothing for it
  await freezeClock("2026-11-29T12:00:00Z");
  await scheduler.tick();
  check(w.calls.length === 0, "Sunday: nothing");
  await freezeClock("2026-11-30T07:59:00Z");
  await scheduler.tick();
  check(w.calls.length === 0 && (await w.enrollment(eLate)).defer_code === "outside_window", "07:59 Monday: still waiting");

  // ---- the clock reaches Monday 08:00: it goes out
  await freezeClock("2026-11-30T08:00:00Z");
  await scheduler.tick();
  e = await w.enrollment(eLate);
  const toKevin = w.calls.filter((c) => c.to.includes("kevin"));
  check(toKevin.length === 1 && toKevin[0].subject.startsWith("First"), `sent once at 08:00 Monday: ${w.calls.length}`);
  check((w.calls as unknown[]).length === 2 && w.calls.some((c) => c.subject.startsWith("Second")), "Colm's Saturday second email (cap) went the same morning");
  check(e.current_step_id === "m2" && e.defer_code === "daily_cap", `moved on; its second Send now waits for the daily cap, not the window: ${JSON.stringify(e)}`);
  await w.checkSlots("after the send");

  w.finish();
  await resetClock();
  console.log("automation-window: ok");
  await testPool.end();
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
