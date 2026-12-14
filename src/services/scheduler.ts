// The tick: what the app does on its own as time passes. One tick at a time across every process (a database
// lock), so two servers, or a slow tick and the next one, never work on the same thing together.
import { tryTakeTickLock } from "@/db/scheduler";
import { now } from "@/lib/clock";
import { log } from "@/lib/log";
import { sweepMissed } from "@/services/commitment";
import { dueEnrollmentIds, ownersWithOpenEnrollments, processEnrollment, reevaluateOwner } from "@/services/automation";
import { processRetries } from "@/services/messaging";

const BATCH = 100;

export type TickReport =
  | { ran: false; reason: "locked" }
  | { ran: true; at: Date; retries: number; enrollmentsDue: number; enrollmentsFailedToRun: number };

type State = { lastTickAt: Date | null; lastReport: TickReport | null; recovered: boolean };
// The server may load this module more than once (instrumentation and routes); the state is shared.
const g = globalThis as unknown as { __arrearsDeskScheduler?: State };
const state: State = (g.__arrearsDeskScheduler ??= { lastTickAt: null, lastReport: null, recovered: false });

/** `lastTickAt` is app time (the virtual clock) of the last finished tick. */
export function schedulerStatus(): { lastTickAt: Date | null; lastReport: TickReport | null } {
  return { lastTickAt: state.lastTickAt, lastReport: state.lastReport };
}

/** Missed-commitment sweep (rule 15). A failure is logged and does not stop the rest of the tick. */
async function sweepMissedCommitments(t: Date): Promise<void> {
  try {
    const swept = await sweepMissed({ t, limit: BATCH });
    await log("debug", "tick.sweep_missed", { at: t.toISOString(), swept: swept.broken, missed: swept.missed });
  } catch (error) {
    await log("error", "tick.sweep_missed_failed", { error: (error as Error).message });
  }
}

/** After a restart: nothing is lost (state lives in the database), but facts may have changed while we were down. */
async function recover(): Promise<void> {
  for (const ownerId of await ownersWithOpenEnrollments()) {
    try {
      await reevaluateOwner({ ownerId });
    } catch (error) {
      await log("error", "tick.recover_failed", { ownerId, error: (error as Error).message });
    }
  }
}

export async function tick(): Promise<TickReport> {
  const lock = await tryTakeTickLock();
  if (!lock) {
    const report: TickReport = { ran: false, reason: "locked" };
    state.lastReport = report;
    return report;
  }
  try {
    if (!state.recovered) {
      state.recovered = true;
      await recover();
    }
    const t = await now();
    await sweepMissedCommitments(t);
    // Sends that were started but not finished (a crash, a provider hiccup) go first.
    const retries = await processRetries({ t, limit: BATCH });
    const due = await dueEnrollmentIds({ t, limit: BATCH });
    let failedToRun = 0;
    for (const enrollmentId of due) {
      try {
        const result = await processEnrollment({ enrollmentId, t });
        if (!result.ok) {
          failedToRun += 1;
          await log("warn", "tick.enrollment_not_run", { enrollmentId, code: result.code, message: result.message });
        }
      } catch (error) {
        failedToRun += 1;
        await log("error", "tick.enrollment_error", { enrollmentId, error: (error as Error).message });
      }
    }
    const report: TickReport = { ran: true, at: t, retries: retries.attempted, enrollmentsDue: due.length, enrollmentsFailedToRun: failedToRun };
    state.lastTickAt = t;
    state.lastReport = report;
    await log("info", "tick", { retries: retries.attempted, due: due.length, failedToRun });
    return report;
  } finally {
    await lock.release();
  }
}

const INTERVAL_MS = 5_000;
const gs = globalThis as unknown as { __arrearsDeskSchedulerTimer?: ReturnType<typeof setInterval> };

/** Starts ticking every few seconds, once per process (also across dev reloads). */
export function startScheduler(): void {
  if (gs.__arrearsDeskSchedulerTimer) return;
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    tick()
      .catch((error) => log("error", "tick.failed", { error: (error as Error).message }))
      .finally(() => {
        busy = false;
      });
  }, INTERVAL_MS);
  timer.unref?.();
  gs.__arrearsDeskSchedulerTimer = timer;
  void log("info", "scheduler.started", { everyMs: INTERVAL_MS });
}
