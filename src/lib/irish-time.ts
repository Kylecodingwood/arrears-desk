// Irish local time helpers. Pure functions: pass in an instant (usually from
// `await now()` in a service), get back what the wall clock in Dublin says.
// Use these instead of handling time zones anywhere else.

export const IRISH_TIME_ZONE = "Europe/Dublin";

/** ISO weekday: 1 = Monday ... 7 = Sunday. */
export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export type IrishParts = {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number;
  second: number;
  weekday: IsoWeekday;
};

const formatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: IRISH_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  weekday: "short",
  hourCycle: "h23",
});

const WEEKDAYS: Record<string, IsoWeekday> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

function toInt(value: string): number {
  return Number.parseInt(value, 10);
}

export function irishParts(instant: Date): IrishParts {
  const parts: Record<string, string> = {};
  for (const part of formatter.formatToParts(instant)) {
    parts[part.type] = part.value;
  }
  const weekday = WEEKDAYS[parts.weekday];
  if (weekday === undefined) {
    throw new Error(`Unexpected weekday from Intl: ${parts.weekday}`);
  }
  return {
    year: toInt(parts.year),
    month: toInt(parts.month),
    day: toInt(parts.day),
    hour: toInt(parts.hour),
    minute: toInt(parts.minute),
    second: toInt(parts.second),
    weekday,
  };
}

/** The Irish calendar date, as "YYYY-MM-DD". */
export function irishDate(instant: Date): string {
  const { year, month, day } = irishParts(instant);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function irishWeekday(instant: Date): IsoWeekday {
  return irishParts(instant).weekday;
}

export function irishHour(instant: Date): number {
  return irishParts(instant).hour;
}

/** Milliseconds Dublin is ahead of UTC at this instant (0 in winter, 1h in summer). */
export function irishOffsetMs(instant: Date): number {
  const p = irishParts(instant);
  const wallClockAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const wholeSeconds = Math.floor(instant.getTime() / 1000) * 1000;
  return wallClockAsUtc - wholeSeconds;
}

/** The instant of local midnight at the start of this instant's Irish day. */
export function irishDayStart(instant: Date): Date {
  const { year, month, day } = irishParts(instant);
  const midnightAsUtc = Date.UTC(year, month - 1, day);
  // Irish DST changes happen at 01:00 UTC, never at local midnight, so the
  // offset at (roughly) midnight is the offset to use.
  const offset = irishOffsetMs(new Date(midnightAsUtc));
  return new Date(midnightAsUtc - offset);
}
