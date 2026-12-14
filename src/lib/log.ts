// One JSON object per line: { level, event, virtualNow, realNow, ...ids }.
// Include the ids you have (batchId, ownerId, messageId, enrollmentId, ...).
// Never log email bodies.

import { now } from "@/lib/clock";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

export async function log(level: LogLevel, event: string, fields: LogFields = {}): Promise<void> {
  const virtualNow = await now();
  // Real (not virtual) time, for cross-checking with provider logs.
  const realNow = new Date(performance.timeOrigin + performance.now());
  const line = JSON.stringify({
    level,
    event,
    virtualNow: virtualNow.toISOString(),
    realNow: realNow.toISOString(),
    ...fields,
  });
  (level === "error" ? console.error : console.log)(line);
}
