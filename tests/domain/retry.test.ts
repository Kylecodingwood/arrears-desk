import { describe, expect, it } from "vitest";

import { inSendWindow, nextRetry, type NextRetryInput } from "@/domain/retry";

const REAL = new Date("2026-11-27T12:00:00Z");
// 2026-10-14 is a Wednesday, Irish summer time (UTC+1), so 19:59 Irish = 18:59Z.
const input = (extra: Partial<NextRetryInput> = {}): NextRetryInput => ({
  attemptCount: 1, firstAttemptRealAt: REAL, realNow: REAL, t: new Date("2026-10-14T10:00:00Z"),
  error: { retryable: true }, source: "manual", ...extra,
});
const minutesLater = (t: Date, m: number) => new Date(t.getTime() + m * 60_000);

describe("nextRetry backoff", () => {
  it("waits 1, 5, 15 and 60 minutes after attempts 1 to 4", () => {
    const t = new Date("2026-10-14T10:00:00Z");
    for (const [attemptCount, minutes] of [[1, 1], [2, 5], [3, 15], [4, 60]]) {
      expect(nextRetry(input({ attemptCount }))).toEqual({ retryAt: minutesLater(t, minutes) });
    }
  });
  it("gives up after the fifth attempt", () => {
    expect(nextRetry(input({ attemptCount: 5 }))).toEqual({ fail: "max_attempts" });
  });
  it("a non-retryable error is permanent at once", () => {
    expect(nextRetry(input({ error: { retryable: false } }))).toEqual({ fail: "permanent" });
  });
  it("stops after 23 hours of real time", () => {
    const realNow = new Date(REAL.getTime() + 23 * 3600_000 + 1);
    expect(nextRetry(input({ realNow }))).toEqual({ fail: "retry_window_expired" });
  });
});

describe("nextRetry for automated email (rule 9)", () => {
  it("19:59 Irish fails, the retry would be 20:00: no retry", () => {
    const t = new Date("2026-10-14T18:59:00Z");
    expect(nextRetry(input({ source: "automation", t }))).toEqual({ fail: "retry_outside_window" });
  });
  it("19:58 Irish fails: retry at 19:59 is fine", () => {
    const t = new Date("2026-10-14T18:58:00Z");
    expect(nextRetry(input({ source: "automation", t }))).toEqual({ retryAt: minutesLater(t, 1) });
  });
  it("23:59 Irish fails: the retry crosses midnight, no retry", () => {
    const t = new Date("2026-10-14T22:59:00Z");
    expect(nextRetry(input({ source: "automation", t, quotaDate: "2026-10-14" }))).toEqual({ fail: "retry_outside_window" });
  });
  it("a retry on another day than the slot holds is refused even inside the window", () => {
    const t = new Date("2026-10-14T10:00:00Z");
    expect(nextRetry(input({ source: "automation", t, quotaDate: "2026-10-13" }))).toEqual({ fail: "retry_outside_window" });
  });
  it("a retry that lands on Sunday is refused", () => {
    // Saturday 2026-10-17 23:30 Irish + 60 min is Sunday; also outside hours. Use Sunday-only case below.
    const t = new Date("2026-10-18T09:00:00Z");
    expect(nextRetry(input({ source: "automation", t }))).toEqual({ fail: "retry_outside_window" });
  });
  it("a retry before 08:00 is refused", () => {
    const t = new Date("2026-10-14T05:00:00Z"); // 06:00 Irish
    expect(nextRetry(input({ source: "automation", t }))).toEqual({ fail: "retry_outside_window" });
  });
});

describe("nextRetry for manual and confirmation email", () => {
  it("retries at the same moments that automation would refuse", () => {
    for (const t of [new Date("2026-10-14T18:59:00Z"), new Date("2026-10-14T22:59:00Z"), new Date("2026-10-18T09:00:00Z")]) {
      for (const source of ["manual", "confirmation"] as const) {
        expect(nextRetry(input({ source, t, quotaDate: "2000-01-01" }))).toEqual({ retryAt: minutesLater(t, 1) });
      }
    }
  });
});

describe("inSendWindow", () => {
  it("is Monday to Saturday, 08:00 up to 20:00 Irish time", () => {
    expect(inSendWindow(new Date("2026-10-14T06:59:00Z"))).toBe(false); // 07:59
    expect(inSendWindow(new Date("2026-10-14T07:00:00Z"))).toBe(true); // 08:00
    expect(inSendWindow(new Date("2026-10-14T18:59:00Z"))).toBe(true); // 19:59
    expect(inSendWindow(new Date("2026-10-14T19:00:00Z"))).toBe(false); // 20:00
    expect(inSendWindow(new Date("2026-10-17T10:00:00Z"))).toBe(true); // Saturday
    expect(inSendWindow(new Date("2026-10-18T10:00:00Z"))).toBe(false); // Sunday
  });
  it("uses winter time too", () => {
    expect(inSendWindow(new Date("2026-12-01T07:59:00Z"))).toBe(false);
    expect(inSendWindow(new Date("2026-12-01T08:00:00Z"))).toBe(true);
    expect(inSendWindow(new Date("2026-12-01T19:59:00Z"))).toBe(true);
    expect(inSendWindow(new Date("2026-12-01T20:00:00Z"))).toBe(false);
  });
});
