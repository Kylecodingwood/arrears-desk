// Commitments (pure): is a plan allowed, which instalments have been missed, and
// how a commitment's status may change. Dates are Irish calendar days
// (`YYYY-MM-DD`); `t` is app time. Marking an instalment paid never touches a
// Receivable's Paid, so there is no allocation here.
import { irishDate } from "@/lib/irish-time";

export type CommitmentKind = "single" | "plan";
export type CommitmentStatus = "active" | "completed" | "broken" | "cancelled";
export type InstalmentStatus = "due" | "paid" | "missed";

export const MAX_INSTALMENTS = 12;
/** The first instalment may fall at most this many days after today. */
export const FIRST_WITHIN_DAYS = 30;
/** An instalment is missed once this many whole days have passed after its date. */
export const GRACE_DAYS = 3;

export type PlanInput = {
  clientId: number;
  kind: CommitmentKind;
  instalments: Array<{ dueDate: string; amountCents: number }>;
};

/** A Receivable the plan is meant to cover. */
export type PlanReceivable = {
  id: number;
  clientId: number;
  outstandingCents: number;
  disputed: boolean;
  /** Another active commitment already covers it. */
  coveredByActive: boolean;
};

export type PlanErrorCode =
  | "no_receivables" | "wrong_client" | "not_owed" | "disputed" | "already_covered"
  | "bad_kind" | "too_many_instalments" | "bad_amount" | "bad_date"
  | "date_not_future" | "dates_not_increasing" | "first_too_late" | "total_too_high";

export type PlanError = { code: PlanErrorCode; message: string; seq?: number; receivableId?: number };

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date in `YYYY-MM-DD` form. */
export function isCalendarDate(text: string): boolean {
  const m = DATE.exec(text);
  if (!m) return false;
  const [y, mo, d] = [Number.parseInt(m[1], 10), Number.parseInt(m[2], 10), Number.parseInt(m[3], 10)];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

/** `YYYY-MM-DD` plus whole days. */
export function addDays(isoDate: string, days: number): string {
  const m = DATE.exec(isoDate);
  if (!m) throw new Error(`not a calendar date: ${isoDate}`);
  const moved = new Date(Date.UTC(Number.parseInt(m[1], 10), Number.parseInt(m[2], 10) - 1, Number.parseInt(m[3], 10) + days));
  return moved.toISOString().slice(0, 10);
}

/**
 * Rules 11 and 12. Returns every problem found (empty means the plan may be
 * recorded). Receivables must belong to the plan's Client, be owed, not
 * disputed and not covered by another active commitment; the total may not
 * exceed what is outstanding on them.
 */
export function validatePlan(input: PlanInput, receivables: PlanReceivable[], t: Date): PlanError[] {
  const errors: PlanError[] = [];
  const today = irishDate(t);

  if (receivables.length === 0) errors.push({ code: "no_receivables", message: "Choose at least one receivable to cover." });
  for (const r of receivables) {
    if (r.clientId !== input.clientId) errors.push({ code: "wrong_client", message: "A commitment covers receivables of one client only.", receivableId: r.id });
    else if (r.outstandingCents <= 0) errors.push({ code: "not_owed", message: "Nothing is outstanding on one of the receivables.", receivableId: r.id });
    else if (r.disputed) errors.push({ code: "disputed", message: "One of the receivables is disputed.", receivableId: r.id });
    else if (r.coveredByActive) errors.push({ code: "already_covered", message: "One of the receivables is already covered by an active commitment.", receivableId: r.id });
  }

  const n = input.instalments.length;
  if (input.kind === "single" && n !== 1) errors.push({ code: "bad_kind", message: "A single payment has exactly one date." });
  if (input.kind === "plan" && n < 2) errors.push({ code: "bad_kind", message: "A payment plan has at least two instalments." });
  if (n > MAX_INSTALMENTS) errors.push({ code: "too_many_instalments", message: `At most ${MAX_INSTALMENTS} instalments.` });

  const lastDay = addDays(today, FIRST_WITHIN_DAYS);
  let previous: string | null = null;
  input.instalments.forEach((inst, index) => {
    const seq = index + 1;
    if (!Number.isSafeInteger(inst.amountCents) || inst.amountCents <= 0) {
      errors.push({ code: "bad_amount", message: `Instalment ${seq}: the amount must be more than zero.`, seq });
    }
    if (!isCalendarDate(inst.dueDate)) {
      errors.push({ code: "bad_date", message: `Instalment ${seq}: not a valid date.`, seq });
      previous = null;
      return;
    }
    if (inst.dueDate <= today) errors.push({ code: "date_not_future", message: `Instalment ${seq}: the date must be after today.`, seq });
    if (previous !== null && inst.dueDate <= previous) {
      errors.push({ code: "dates_not_increasing", message: `Instalment ${seq}: dates must be in order, each later than the one before.`, seq });
    }
    if (seq === 1 && inst.dueDate > lastDay) {
      errors.push({ code: "first_too_late", message: `The first instalment must be within ${FIRST_WITHIN_DAYS} days of today.`, seq });
    }
    previous = inst.dueDate;
  });

  const total = input.instalments.reduce((sum, i) => sum + (Number.isSafeInteger(i.amountCents) ? i.amountCents : 0), 0);
  const outstanding = receivables.reduce((sum, r) => sum + Math.max(r.outstandingCents, 0), 0);
  if (total > outstanding) {
    errors.push({ code: "total_too_high", message: "The instalments add up to more than what is outstanding on the receivables." });
  }
  return errors;
}

/** Rule 15: unpaid (`due`) instalments whose date was more than 3 days ago; from 00:00 Irish time on the 4th day. */
export function missedInstalments<T extends { dueDate: string; status: InstalmentStatus }>(instalments: T[], t: Date): T[] {
  const today = irishDate(t);
  return instalments.filter((i) => i.status === "due" && today > addDays(i.dueDate, GRACE_DAYS));
}

export type CommitmentEvent = "all_paid" | "missed" | "cancel" | "paid_undone";

/**
 * The status after an event. Broken and cancelled never move (a late payment
 * on a broken commitment leaves it broken); a completed one goes back to
 * active only when a payment is undone. An event that changes nothing returns
 * the status it was given.
 */
export function nextStatus(status: CommitmentStatus, event: CommitmentEvent): CommitmentStatus {
  if (status === "active") {
    if (event === "all_paid") return "completed";
    if (event === "missed") return "broken";
    if (event === "cancel") return "cancelled";
  }
  if (status === "completed" && event === "paid_undone") return "active";
  return status;
}

/** The instalments are all paid. */
export function allPaid(instalments: Array<{ status: InstalmentStatus }>): boolean {
  return instalments.length > 0 && instalments.every((i) => i.status === "paid");
}

/** Rule-free hint: the promise is now more than what the file says is owed. The commitment is not changed. */
export function overCommitted(totalCents: number, currentOutstandingCents: number): boolean {
  return totalCents > currentOutstandingCents;
}
