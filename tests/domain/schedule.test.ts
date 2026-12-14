import { describe, expect, it } from "vitest";

import { inSendWindow, nextDayWindowStart, nextWindowStart } from "@/domain/schedule";

const at = (iso: string) => new Date(iso);

describe("inSendWindow", () => {
  // 2026-03-28 is a Saturday, before the clocks change (UTC+0); 2026-03-30 is a Monday (UTC+1).
  it("is open on Saturday 19:59 and closed from 20:00", () => {
    expect(inSendWindow(at("2026-03-28T19:59:00Z"))).toBe(true);
    expect(inSendWindow(at("2026-03-28T20:00:00Z"))).toBe(false);
  });
  it("opens at 08:00 and is closed before", () => {
    expect(inSendWindow(at("2026-03-27T07:59:00Z"))).toBe(false);
    expect(inSendWindow(at("2026-03-27T08:00:00Z"))).toBe(true);
  });
  it("never opens on Sunday", () => {
    // 2026-03-29 is the Sunday the clocks go forward (01:00Z).
    for (const iso of ["2026-03-29T00:00:00Z", "2026-03-29T08:00:00Z", "2026-03-29T12:00:00Z", "2026-03-29T19:59:00Z"]) {
      expect(inSendWindow(at(iso))).toBe(false);
    }
    expect(inSendWindow(at("2026-11-29T12:00:00Z"))).toBe(false);
  });
  it("uses Irish summer time: 08:00 on 2026-07-01 is 07:00Z", () => {
    expect(inSendWindow(at("2026-07-01T06:59:00Z"))).toBe(false);
    expect(inSendWindow(at("2026-07-01T07:00:00Z"))).toBe(true);
    expect(inSendWindow(at("2026-07-01T18:59:00Z"))).toBe(true);
    expect(inSendWindow(at("2026-07-01T19:00:00Z"))).toBe(false);
  });
});

describe("nextWindowStart", () => {
  it("is the instant itself inside the window", () => {
    expect(nextWindowStart(at("2026-03-28T19:59:00Z"))).toEqual(at("2026-03-28T19:59:00Z"));
  });
  it("moves Saturday 20:00 to Monday 08:00 IST (07:00Z)", () => {
    expect(nextWindowStart(at("2026-03-28T20:00:00Z"))).toEqual(at("2026-03-30T07:00:00Z"));
  });
  it("moves a Sunday to Monday 08:00", () => {
    expect(nextWindowStart(at("2026-03-29T10:00:00Z"))).toEqual(at("2026-03-30T07:00:00Z"));
  });
  it("moves early morning to 08:00 the same day", () => {
    expect(nextWindowStart(at("2026-03-27T05:00:00Z"))).toEqual(at("2026-03-27T08:00:00Z"));
  });
  it("moves a weekday evening to the next morning", () => {
    expect(nextWindowStart(at("2026-03-26T21:00:00Z"))).toEqual(at("2026-03-27T08:00:00Z"));
  });
});

describe("nextDayWindowStart", () => {
  it("goes from Saturday to Monday", () => {
    expect(nextDayWindowStart(at("2026-03-28T10:00:00Z"))).toEqual(at("2026-03-30T07:00:00Z"));
  });
  it("goes from a weekday to the next day, even in the morning", () => {
    expect(nextDayWindowStart(at("2026-03-26T09:00:00Z"))).toEqual(at("2026-03-27T08:00:00Z"));
  });
  it("goes from Sunday to Monday", () => {
    expect(nextDayWindowStart(at("2026-03-29T10:00:00Z"))).toEqual(at("2026-03-30T07:00:00Z"));
  });
  it("goes from Friday to Saturday", () => {
    expect(nextDayWindowStart(at("2026-03-27T10:00:00Z"))).toEqual(at("2026-03-28T08:00:00Z"));
  });
});
