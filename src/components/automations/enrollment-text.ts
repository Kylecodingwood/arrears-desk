import { formatDateTime } from "@/components/owners/format";

/** Why a running enrollment is waiting at its Send step, in words staff can read. */
export function deferWords(code: string | null): string | null {
  if (code === "daily_cap") return "one automated email a day per owner";
  if (code === "outside_window") return "outside sending hours (Mon-Sat, 08:00-20:00)";
  return code;
}

/** One line saying what an enrollment is waiting for (or why it stopped), or null when there is nothing to say. */
export function enrollmentReason(e: {
  status: string; holdDetail: string | null; holdCode: string | null; deferCode: string | null;
  failureReason: string | null; nextRunAt: Date | null; waitUntil?: Date | null;
}): string | null {
  if (e.status === "held") return `Held: ${e.holdDetail ?? e.holdCode ?? "waiting"}`;
  if (e.status === "failed") return `Failed: ${e.failureReason ?? "unknown reason"}`;
  if (e.status === "running" && e.deferCode) {
    return `Waiting: ${deferWords(e.deferCode)}${e.nextRunAt ? `; expected to send ${formatDateTime(e.nextRunAt)}` : ""}`;
  }
  if (e.status === "running" && e.waitUntil) return `Waiting until ${formatDateTime(e.waitUntil)}`;
  return null;
}
