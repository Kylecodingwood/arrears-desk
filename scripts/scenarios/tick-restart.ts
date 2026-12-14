// The tick: two at once means one works and the other stands down; a restart (the process forgets everything it
// held in memory) loses nothing, an enrollment waiting in a Wait carries on once the clock moves, and an email whose
// first transaction committed before a crash goes out exactly once; each tick does its three jobs in order.

import { check, testPool } from "./_lib/db";
import { chaseCanvas, world } from "./_lib/automation";
import { freezeClock, importOriginal, ownerId, resetClock } from "./_lib/messaging";
import { tryTakeTickLock } from "@/db/scheduler";
import { claimQuota, insertOutbound } from "@/db/messaging";
import { withTx } from "@/db/tx";
import type { Canvas } from "@/domain/canvas";

// Log lines are JSON on stdout; keep them so the order of events can be checked.
const events: Array<{ event: string; [k: string]: unknown }> = [];
const realLog = console.log;
console.log = (...args: unknown[]) => {
  try {
    events.push(JSON.parse(String(args[0])));
  } catch {
    realLog(...args);
  }
};

/** A Send then a Wait, then the Branch: the Branch is reached by the clock alone. */
const waitCanvas: Canvas = {
  nodes: chaseCanvas.nodes.filter((n) => n.id !== "m2"),
  edges: [
    { source: "s", target: "m1" },
    { source: "m1", target: "w" },
    { source: "w", target: "b" },
    { source: "b", target: "e", sourceHandle: "yes" },
    { source: "b", target: "e", sourceHandle: "no" },
  ],
};

async function main() {
  await importOriginal();
  const w = await world();
  const g = globalThis as unknown as { __arrearsDeskScheduler?: unknown };
  const loadScheduler = async () => {
    // A new process: its memory (the scheduler's state, the loaded module) starts empty; the database is all it has.
    delete g.__arrearsDeskScheduler;
    delete require.cache[require.resolve("@/services/scheduler")];
    return require("@/services/scheduler") as typeof import("@/services/scheduler");
  };
  let scheduler = await loadScheduler();
  const automationId = await w.liveAutomation("Wait", waitCanvas);

  // ---- 1. two ticks at once: one works, the other finds the lock taken
  const names = ["Kevin Kinsella", "Colm Keane", "Tadhg Kavanagh", "Clodagh Brennan", "Emer Power", "Liam Gallagher"];
  const t0 = await freezeClock("2026-11-23T10:00:00Z");
  const first: Record<string, number> = {};
  for (const n of names) first[n] = await w.enroll(automationId, await ownerId(n));
  const pair = await Promise.all([scheduler.tick(), scheduler.tick()]);
  check(pair.filter((r) => r.ran).length === 1 && pair.filter((r) => !r.ran && r.reason === "locked").length === 1, `one ran, one stood down: ${JSON.stringify(pair)}`);
  check(w.calls.length === names.length, `each owner got exactly one email: ${w.calls.length}`);
  for (const n of names) check((await w.autoMessages(await ownerId(n))) === 1, `${n}: one message`);
  await w.checkSlots("after the pair");
  // With the lock held elsewhere, neither of two ticks runs.
  const lock = await tryTakeTickLock();
  check(lock !== null, "lock is free again after the tick");
  const none = await Promise.all([scheduler.tick(), scheduler.tick()]);
  check(none.every((r) => !r.ran), "nobody ticks while the lock is held");
  await lock.release();
  check((await scheduler.tick()).ran, "and ticking works again once it is released");

  // ---- 2. a restart in the middle of a Wait
  const kevin = first["Kevin Kinsella"];
  let e = await w.enrollment(kevin);
  check(e.status === "running" && e.current_step_id === "w", `waiting: ${JSON.stringify(e)}`);
  const waitEnds = e.next_run_at;
  check(waitEnds?.toISOString() === "2026-11-23T11:00:00.000Z", "the Wait ends an hour on");
  // The process is gone; a new one starts with nothing in memory.
  scheduler = await loadScheduler();
  check(scheduler.schedulerStatus().lastTickAt === null, "the new process remembers no tick");
  await freezeClock("2026-11-23T10:30:00Z");
  const early = await scheduler.tick();
  check(early.ran && early.enrollmentsDue === 0 && (await w.enrollment(kevin)).current_step_id === "w", "half way through the Wait nothing moves");
  await freezeClock("2026-11-23T11:01:00Z");
  const late = await scheduler.tick();
  check(late.ran && late.enrollmentsDue >= 1, `after the Wait: ${JSON.stringify(late)}`);
  check((await w.enrollment(kevin)).status === "completed", "the enrollment finished after the restart");
  check(scheduler.schedulerStatus().lastTickAt?.toISOString() === "2026-11-23T11:01:00.000Z", "the tick is reported");
  check(w.calls.length === names.length, "the restart sent nothing again");

  // ---- 3. a crash between the first transaction and the provider call
  const deirdre = await ownerId("Deirdre Dunne");
  const t3 = await freezeClock("2026-11-24T10:00:00Z");
  const crashed = await w.enroll(automationId, deirdre);
  // What the Send does in its first transaction, then the process dies before calling the provider.
  const row = await w.enrollment(crashed);
  check(row.current_step_id === "s", "just joined");
  const owner = (await testPool.query<{ email: string }>("select email from owner where id = $1", [deirdre])).rows[0];
  const key = `auto:${crashed}:m1`;
  await testPool.query("update automation_enrollment set current_step_id = 'm1', current_step_type = 'send' where id = $1", [crashed]);
  await withTx(async (tx) => {
    const id = await insertOutbound(tx, {
      ownerId: deirdre, clientId: w.clientId, source: "automation", templateKey: null, sendGroupId: null, subject: "First Deirdre",
      bodyText: "You owe money.", toAddress: owner.email, replyToken: "b".repeat(32), idempotencyKey: key,
      automation: { automationId, enrollmentId: crashed, stepId: "m1" }, at: t3,
    });
    check(id !== null, "message inserted");
    check(await claimQuota(tx, { ownerId: deirdre, irishDate: "2026-11-24", messageId: id, at: t3 }), "slot taken");
  });
  check((await w.autoMessages(deirdre, ["sending"])) === 1, "the message waits, unsent");
  // A second enrollment, due at its Branch, to show the order of work within one tick.
  const colm = first["Colm Keane"];
  check((await w.enrollment(colm)).status === "completed", "Colm finished in the earlier tick");
  const waiter = await ownerId("Sorcha Mac Giolla");
  const ew = await w.enroll(automationId, waiter);
  await w.run(ew, t3); // sends, now in the Wait
  check((await w.enrollment(ew)).current_step_id === "w", "waiting");
  const callsBefore = w.calls.length;
  await freezeClock("2026-11-24T11:30:00Z");
  events.length = 0;
  scheduler = await loadScheduler();
  const report = await scheduler.tick();
  check(report.ran, "ticked");
  const crashSends = w.calls.length - callsBefore;
  check(crashSends === 1 && w.calls[w.calls.length - 1].idempotencyKey === key, `the lost email went out once, with its own key: ${crashSends}`);
  check((await w.autoMessages(deirdre, ["sent"])) === 1 && (await w.autoMessages(deirdre)) === 1, "one message, sent");
  await w.checkSlots("after the recovery");
  e = await w.enrollment(crashed);
  check(e.current_step_id === "w" && e.status === "running", `the enrollment moved past the Send without another email: ${JSON.stringify(e)}`);
  const again = await scheduler.tick();
  check(again.ran && w.calls.length === callsBefore + 1, "a second tick sends nothing more");

  // ---- 4. the order of work within a tick
  const tickEvents = events.slice(0, events.findIndex((x) => x.event === "tick") + 1);
  const at = (match: (x: { event: string; [k: string]: unknown }) => boolean) => tickEvents.findIndex(match);
  const sweep = at((x) => x.event === "tick.sweep_missed");
  const retry = at((x) => x.event === "email.send" && x.idempotencyKey === key);
  const branch = at((x) => x.event === "enrollment.branch" && x.enrollmentId === ew);
  const done = at((x) => x.event === "tick");
  check(sweep >= 0 && retry >= 0 && branch >= 0 && done >= 0, `all four events are logged: ${JSON.stringify(tickEvents.map((x) => x.event))}`);
  check(sweep < retry && retry < branch && branch < done, `missed sweep, then retries, then enrollments, then the summary: ${sweep} ${retry} ${branch} ${done}`);

  w.finish();
  await resetClock();
  console.log = realLog;
  console.log("tick-restart: ok");
  await testPool.end();
  process.exit(0);
}

main().catch((error) => {
  console.log = realLog;
  console.error(error);
  process.exit(1);
});
