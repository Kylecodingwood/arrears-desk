// The application clock. `await now()` is the only way app code may ask for
// the current time (scripts/check-rules.mjs enforces this). Services read it
// once and pass it into src/domain as a parameter.
//
// The clock can be moved while the app runs, without a restart, so the time
// rules (PRODUCT_RULES 9, 12, 15) can be tested. Settings live in one row of
// the app_clock table, shared by every process (dev server, workers, CLI):
//
//   now = virtualAnchor + (realNow - realAnchor) * speed
//
// No row means real time. speed 0 freezes time; speed 288 makes a day last
// five minutes. Settings are cached for CACHE_TTL_MS, so a change made by
// another process (e.g. `npm run clock`) shows up within about a second.

import { dbClockStore } from "@/db/clock";

export {
  IRISH_TIME_ZONE,
  irishDate,
  irishDayStart,
  irishHour,
  irishOffsetMs,
  irishParts,
  irishWeekday,
  type IrishParts,
  type IsoWeekday,
} from "@/lib/irish-time";

export type ClockSettings = {
  virtualAnchor: Date;
  realAnchor: Date;
  speed: number;
};

export interface ClockStore {
  load(): Promise<ClockSettings | null>;
  save(settings: ClockSettings): Promise<void>;
  clear(): Promise<void>;
}

export const CACHE_TTL_MS = 1000;

let store: ClockStore = dbClockStore;
let cache: { settings: ClockSettings | null; loadedAt: number } | null = null;
let inFlight: Promise<ClockSettings | null> | null = null;

function realNowMs(): number {
  return Date.now();
}

/** Pure: the virtual time for given settings at a given real time. */
export function virtualTime(settings: ClockSettings | null, realMs: number): Date {
  if (!settings) return new Date(realMs);
  const elapsed = realMs - settings.realAnchor.getTime();
  return new Date(settings.virtualAnchor.getTime() + elapsed * settings.speed);
}

async function loadFresh(): Promise<ClockSettings | null> {
  if (!inFlight) {
    inFlight = store
      .load()
      .then((settings) => {
        cache = { settings, loadedAt: realNowMs() };
        return settings;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}

async function currentSettings(): Promise<ClockSettings | null> {
  if (cache && realNowMs() - cache.loadedAt < CACHE_TTL_MS) {
    return cache.settings;
  }
  return loadFresh();
}

/** The current application time. */
export async function now(): Promise<Date> {
  const settings = await currentSettings();
  return virtualTime(settings, realNowMs());
}

/** The stored clock settings, or null when the clock follows real time. */
export async function getClockSettings(): Promise<ClockSettings | null> {
  return loadFresh();
}

async function write(settings: ClockSettings): Promise<void> {
  await store.save(settings);
  cache = { settings, loadedAt: realNowMs() };
}

function checkSpeed(speed: number): void {
  if (!Number.isFinite(speed) || speed < 0) {
    throw new Error(`Clock speed must be a finite number >= 0, got ${speed}`);
  }
}

/**
 * Jump to `at`. Time keeps running at the current speed unless `speed` is
 * given; pass `{ speed: 0 }` to freeze it there.
 */
export async function setNow(at: Date, options: { speed?: number } = {}): Promise<void> {
  const current = await loadFresh();
  const speed = options.speed ?? current?.speed ?? 1;
  checkSpeed(speed);
  await write({ virtualAnchor: at, realAnchor: new Date(realNowMs()), speed });
}

/** Move the clock forward (or back, with a negative value) by `ms`. */
export async function advanceBy(ms: number): Promise<void> {
  const current = await loadFresh();
  const realMs = realNowMs();
  const from = virtualTime(current, realMs);
  await write({
    virtualAnchor: new Date(from.getTime() + ms),
    realAnchor: new Date(realMs),
    speed: current?.speed ?? 1,
  });
}

/** Change how fast time runs from the current moment (0 = frozen, 1 = real). */
export async function setSpeed(speed: number): Promise<void> {
  checkSpeed(speed);
  const current = await loadFresh();
  const realMs = realNowMs();
  await write({
    virtualAnchor: virtualTime(current, realMs),
    realAnchor: new Date(realMs),
    speed,
  });
}

/** Go back to real time. */
export async function resetClock(): Promise<void> {
  await store.clear();
  cache = { settings: null, loadedAt: realNowMs() };
}

/** For tests: swap the storage (e.g. memoryClockStore()) and drop the cache. */
export function useClockStore(next: ClockStore): void {
  store = next;
  cache = null;
  inFlight = null;
}

/** For tests: an in-memory store that behaves like the app_clock table. */
export function memoryClockStore(): ClockStore & { settings: ClockSettings | null } {
  return {
    settings: null,
    async load() {
      return this.settings;
    },
    async save(settings) {
      this.settings = settings;
    },
    async clear() {
      this.settings = null;
    },
  };
}
