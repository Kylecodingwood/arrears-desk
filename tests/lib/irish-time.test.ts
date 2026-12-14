import { describe, expect, it } from "vitest";

import {
  irishDate,
  irishDayStart,
  irishHour,
  irishOffsetMs,
  irishParts,
  irishWeekday,
} from "@/lib/irish-time";

const HOUR = 60 * 60 * 1000;

describe("Irish time", () => {
  it("is UTC+0 in winter and UTC+1 in summer", () => {
    expect(irishOffsetMs(new Date("2026-01-15T12:00:00Z"))).toBe(0);
    expect(irishOffsetMs(new Date("2026-07-15T12:00:00Z"))).toBe(HOUR);
  });

  it("springs forward at 01:00 UTC on 29 March 2026 (01:00 local becomes 02:00)", () => {
    const before = new Date("2026-03-29T00:59:00Z");
    const after = new Date("2026-03-29T01:00:00Z");
    expect(irishParts(before)).toMatchObject({ hour: 0, minute: 59 });
    expect(irishParts(after)).toMatchObject({ hour: 2, minute: 0 });
    expect(irishOffsetMs(before)).toBe(0);
    expect(irishOffsetMs(after)).toBe(HOUR);
  });

  it("falls back at 01:00 UTC on 25 October 2026 (02:00 local becomes 01:00)", () => {
    expect(irishParts(new Date("2026-10-25T00:59:00Z"))).toMatchObject({ hour: 1, minute: 59 });
    expect(irishParts(new Date("2026-10-25T01:00:00Z"))).toMatchObject({ hour: 1, minute: 0 });
  });

  it("puts 07:30 UTC inside the 08:00-20:00 window in summer but not in winter", () => {
    expect(irishHour(new Date("2026-06-01T07:30:00Z"))).toBe(8);
    expect(irishHour(new Date("2026-12-07T07:30:00Z"))).toBe(7);
  });

  it("rolls over to the next Irish date before UTC does in summer", () => {
    const instant = new Date("2026-06-30T23:30:00Z");
    expect(irishDate(instant)).toBe("2026-07-01");
    expect(irishWeekday(instant)).toBe(3); // Wednesday
  });

  it("numbers weekdays Monday = 1 to Sunday = 7", () => {
    expect(irishWeekday(new Date("2026-11-23T12:00:00Z"))).toBe(1);
    expect(irishWeekday(new Date("2026-11-28T12:00:00Z"))).toBe(6);
    expect(irishWeekday(new Date("2026-11-29T12:00:00Z"))).toBe(7);
  });

  it("finds the start of the Irish day in winter, summer and on DST days", () => {
    expect(irishDayStart(new Date("2026-01-15T15:00:00Z")).toISOString()).toBe(
      "2026-01-15T00:00:00.000Z",
    );
    expect(irishDayStart(new Date("2026-07-15T15:00:00Z")).toISOString()).toBe(
      "2026-07-14T23:00:00.000Z",
    );
    // Spring-forward day starts in winter time; fall-back day starts in summer time.
    expect(irishDayStart(new Date("2026-03-29T12:00:00Z")).toISOString()).toBe(
      "2026-03-29T00:00:00.000Z",
    );
    expect(irishDayStart(new Date("2026-10-25T12:00:00Z")).toISOString()).toBe(
      "2026-10-24T23:00:00.000Z",
    );
  });
});
