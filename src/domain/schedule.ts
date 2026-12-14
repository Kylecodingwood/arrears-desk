// When automated emails may go out (pure). Rule 9: Monday to Saturday, from
// 08:00 up to (not including) 20:00 Irish time. Anything else waits for the
// start of the next window.

import { irishHour, irishOffsetMs, irishParts, irishWeekday } from "@/lib/irish-time";

export const WINDOW_START_HOUR = 8;
export const WINDOW_END_HOUR = 20;

/** Rule 9: Monday to Saturday, from 08:00 up to (not including) 20:00 Irish time. */
export function inSendWindow(instant: Date): boolean {
  const hour = irishHour(instant);
  return irishWeekday(instant) <= 6 && hour >= WINDOW_START_HOUR && hour < WINDOW_END_HOUR;
}

/** The instant of 08:00 Irish time on the calendar day that is `daysAhead` days after the Irish day of `instant`. */
function windowStartOn(instant: Date, daysAhead: number): Date {
  const { year, month, day } = irishParts(instant);
  const target = new Date(Date.UTC(year, month - 1, day + daysAhead, WINDOW_START_HOUR));
  // `target` is 08:00 as if Ireland were on UTC; shift by the real offset that day.
  return new Date(target.getTime() - irishOffsetMs(target));
}

/** The first Monday-to-Saturday 08:00 from tomorrow on (used when today's email slot is taken). */
export function nextDayWindowStart(instant: Date): Date {
  const weekday = irishWeekday(instant);
  // Sat skips Sunday and lands on Monday; every other day lands on tomorrow.
  const daysAhead = weekday === 6 ? 2 : 1;
  return windowStartOn(instant, daysAhead);
}

/** The instant itself when it is inside the window, otherwise the start of the next window. */
export function nextWindowStart(instant: Date): Date {
  if (inSendWindow(instant)) return instant;
  if (irishWeekday(instant) <= 6 && irishHour(instant) < WINDOW_START_HOUR) return windowStartOn(instant, 0);
  return nextDayWindowStart(instant);
}
