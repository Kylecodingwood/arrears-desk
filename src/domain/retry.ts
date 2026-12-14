// What to do after a failed send (pure). Backoff is 1, 5, 15, 60 minutes of
// app time, at most 5 attempts. Automated emails never retry outside the
// sending window (Mon-Sat 08:00-20:00 Irish time) or on another Irish day
// than the one whose daily slot they hold (rule 9). Manual and confirmation
// emails are not bound by either.

import { irishDate } from "@/lib/irish-time";

import { inSendWindow } from "./schedule";

export type SendSource = "manual" | "automation" | "confirmation";

export const BACKOFF_MINUTES = [1, 5, 15, 60] as const;
export const MAX_ATTEMPTS = BACKOFF_MINUTES.length + 1;
/** The provider de-duplicates for 24h of real time; stop automatic retries a little before. */
export const RETRY_REAL_LIMIT_MS = 23 * 60 * 60 * 1000;

export type RetryFailure = "permanent" | "max_attempts" | "retry_outside_window" | "retry_window_expired";

export type RetryDecision = { retryAt: Date } | { fail: RetryFailure };

export { inSendWindow };

export type NextRetryInput = {
  /** Attempts made so far, including the one that just failed (>= 1). */
  attemptCount: number;
  firstAttemptRealAt: Date;
  realNow: Date;
  /** App time of the failed attempt. */
  t: Date;
  error: { retryable: boolean };
  source: SendSource;
  /** The Irish day of the daily slot the email holds (automation). Defaults to the day of `t`. */
  quotaDate?: string;
};

export function nextRetry(input: NextRetryInput): RetryDecision {
  if (!input.error.retryable) return { fail: "permanent" };
  if (input.attemptCount >= MAX_ATTEMPTS) return { fail: "max_attempts" };
  if (input.realNow.getTime() - input.firstAttemptRealAt.getTime() > RETRY_REAL_LIMIT_MS) {
    return { fail: "retry_window_expired" };
  }
  const minutes = BACKOFF_MINUTES[Math.max(input.attemptCount, 1) - 1];
  const retryAt = new Date(input.t.getTime() + minutes * 60_000);
  if (input.source === "automation") {
    const day = input.quotaDate ?? irishDate(input.t);
    if (!inSendWindow(retryAt) || irishDate(retryAt) !== day) return { fail: "retry_outside_window" };
  }
  return { retryAt };
}
