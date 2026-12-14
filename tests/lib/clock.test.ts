import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CACHE_TTL_MS,
  advanceBy,
  memoryClockStore,
  now,
  resetClock,
  setNow,
  setSpeed,
  useClockStore,
  virtualTime,
} from "@/lib/clock";

const REAL_START = new Date("2026-11-26T10:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

let store: ReturnType<typeof memoryClockStore>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(REAL_START);
  store = memoryClockStore();
  useClockStore(store);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("virtualTime", () => {
  it("returns real time with no settings", () => {
    expect(virtualTime(null, REAL_START.getTime())).toEqual(REAL_START);
  });

  it("scales elapsed real time by speed", () => {
    const settings = {
      virtualAnchor: new Date("2026-03-02T09:00:00Z"),
      realAnchor: REAL_START,
      speed: 288,
    };
    const fiveMinutesLater = REAL_START.getTime() + 5 * 60 * 1000;
    expect(virtualTime(settings, fiveMinutesLater).toISOString()).toBe(
      "2026-03-03T09:00:00.000Z",
    );
  });
});

describe("clock", () => {
  it("follows real time by default", async () => {
    expect(await now()).toEqual(REAL_START);
    vi.advanceTimersByTime(2000);
    expect((await now()).getTime()).toBe(REAL_START.getTime() + 2000);
  });

  it("freezes time with setNow(..., { speed: 0 })", async () => {
    const fixed = new Date("2026-03-02T09:00:00Z");
    await setNow(fixed, { speed: 0 });
    vi.advanceTimersByTime(60_000);
    expect(await now()).toEqual(fixed);
  });

  it("keeps ticking from the new time by default", async () => {
    await setNow(new Date("2026-03-02T09:00:00Z"));
    vi.advanceTimersByTime(1500);
    expect((await now()).toISOString()).toBe("2026-03-02T09:00:01.500Z");
  });

  it("advanceBy moves the clock forward, even when frozen", async () => {
    await setNow(new Date("2026-03-02T09:00:00Z"), { speed: 0 });
    await advanceBy(3 * DAY);
    expect((await now()).toISOString()).toBe("2026-03-05T09:00:00.000Z");
  });

  it("setSpeed makes a day pass in five minutes from the current moment", async () => {
    await setNow(new Date("2026-03-02T09:00:00Z"), { speed: 0 });
    await setSpeed(288);
    vi.advanceTimersByTime(5 * 60 * 1000);
    expect((await now()).toISOString()).toBe("2026-03-03T09:00:00.000Z");
  });

  it("resetClock returns to real time", async () => {
    await setNow(new Date("2020-01-01T00:00:00Z"), { speed: 0 });
    await resetClock();
    expect(await now()).toEqual(REAL_START);
  });

  it("rejects a negative or non-finite speed", async () => {
    await expect(setSpeed(-1)).rejects.toThrow(/speed/);
    await expect(setSpeed(Number.POSITIVE_INFINITY)).rejects.toThrow(/speed/);
  });

  it("sees a change made by another process once the cache expires", async () => {
    expect(await now()).toEqual(REAL_START); // loads and caches "no settings"
    // Another process (e.g. `npm run clock`) writes straight to the store.
    store.settings = {
      virtualAnchor: new Date("2030-01-01T00:00:00Z"),
      realAnchor: new Date(REAL_START.getTime() + 10),
      speed: 0,
    };
    vi.advanceTimersByTime(10);
    expect((await now()).getTime()).toBe(REAL_START.getTime() + 10); // still cached
    vi.advanceTimersByTime(CACHE_TTL_MS);
    expect((await now()).toISOString()).toBe("2030-01-01T00:00:00.000Z");
  });

  it("sees its own writes immediately", async () => {
    expect(await now()).toEqual(REAL_START);
    await setNow(new Date("2030-01-01T00:00:00Z"), { speed: 0 });
    expect((await now()).toISOString()).toBe("2030-01-01T00:00:00.000Z");
  });
});
