// Balances and what may be chased (pure). Money is integer cents; every sum
// stays per Client because money owed to one Client never pays another's.

/** One Receivable as the balance rules see it. `dueDate` is an Irish calendar day, `YYYY-MM-DD`. */
export type BalanceReceivable = {
  id: number;
  clientId: number;
  unitId: number;
  outstandingCents: number;
  dueDate: string;
  disputed: boolean;
  unitSold: boolean;
  unitArchived: boolean;
};

/** A commitment covering a Receivable, with the Receivable's outstanding when the commitment was recorded. */
export type Coverage = {
  receivableId: number;
  commitmentId?: number;
  commitmentStatus: "active" | "completed" | "broken" | "cancelled";
  outstandingAtRecordCents: number;
};

export type ClientBalance = { clientId: number; balanceCents: number };

const sum = (items: Array<{ outstandingCents: number }>): number =>
  items.reduce((total, r) => total + r.outstandingCents, 0);

/** What is still unpaid on a Unit's Receivables. Archived Units count for nothing here (their amount is listed apart). */
export function unitBalance(receivables: BalanceReceivable[]): number {
  return sum(receivables.filter((r) => !r.unitArchived));
}

function byClient(receivables: BalanceReceivable[]): ClientBalance[] {
  const totals = new Map<number, number>();
  for (const r of receivables) totals.set(r.clientId, (totals.get(r.clientId) ?? 0) + r.outstandingCents);
  return [...totals].map(([clientId, balanceCents]) => ({ clientId, balanceCents })).sort((a, b) => a.clientId - b.clientId);
}

/** The balance per Client over Units that are not archived. Never netted across Clients. */
export function clientBalances(receivables: BalanceReceivable[]): ClientBalance[] {
  return byClient(receivables.filter((r) => !r.unitArchived));
}

/** The amount on archived Units per Client, shown on its own and left out of the balance. */
export function archivedAmounts(receivables: BalanceReceivable[]): ClientBalance[] {
  return byClient(receivables.filter((r) => r.unitArchived));
}

/**
 * A completed commitment still holds off chasing while the file has not shown
 * a payment: the Receivable's outstanding is no lower than when it was recorded.
 */
export function awaitingFileConfirmation(c: Coverage, outstandingCents: number): boolean {
  return c.commitmentStatus === "completed" && c.outstandingAtRecordCents <= outstandingCents;
}

/** Is this Receivable held off chasing by a commitment? Broken and cancelled commitments hold nothing. */
export function heldByCommitment(receivable: Pick<BalanceReceivable, "id" | "outstandingCents">, coverage: Coverage[]): boolean {
  return coverage.some(
    (c) =>
      c.receivableId === receivable.id &&
      (c.commitmentStatus === "active" || awaitingFileConfirmation(c, receivable.outstandingCents)),
  );
}

/**
 * Receivables an automation may chase: due (the due day itself counts, `today`
 * is the Irish date), not disputed, not held by a commitment, Unit not sold,
 * Unit not archived.
 */
export function chaseableReceivables(receivables: BalanceReceivable[], today: string, coverage: Coverage[]): BalanceReceivable[] {
  return receivables.filter(
    (r) => r.dueDate <= today && !r.disputed && !r.unitSold && !r.unitArchived && !heldByCommitment(r, coverage),
  );
}

/** The chaseable amount; zero or less means there is nothing to chase. */
export function chaseableBalance(receivables: BalanceReceivable[], today: string, coverage: Coverage[]): number {
  return sum(chaseableReceivables(receivables, today, coverage));
}

/** The number the Owner list sorts by: the positive Client balances added up, never offset by a credit elsewhere. */
export function sortKeyForOwner(balances: ClientBalance[]): number {
  return balances.reduce((total, b) => total + Math.max(b.balanceCents, 0), 0);
}

export type DueStatus =
  | { kind: "settled" }
  | { kind: "overpaid" }
  | { kind: "due_in"; days: number }
  | { kind: "overdue"; days: number };

const dayNumber = (isoDate: string): number => {
  const [y, m, d] = isoDate.split("-").map((p) => Number.parseInt(p, 10));
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
};

/** What the Owner page says about a Receivable: paid up, overpaid, due in N days, or N days overdue. */
export function dueStatus(outstandingCents: number, dueDate: string, today: string): DueStatus {
  if (outstandingCents === 0) return { kind: "settled" };
  if (outstandingCents < 0) return { kind: "overpaid" };
  const days = dayNumber(today) - dayNumber(dueDate);
  return days > 0 ? { kind: "overdue", days } : { kind: "due_in", days: Math.abs(days) };
}
