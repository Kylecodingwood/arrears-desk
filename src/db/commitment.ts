// SQL for commitments: the commitment, the Receivables it covers, its
// instalments. A recorded plan's dates and amounts are never updated (there is
// no statement here that does it); only statuses change, each with the old
// status in the `where`.
import type { Tx } from "@/db/tx";
import type { CommitmentKind, CommitmentStatus, InstalmentStatus } from "@/domain/commitment";
import { centsFromDb } from "@/domain/money";
import { pool } from "@/lib/db";

const int = (text: string): number => Number.parseInt(text, 10);

export async function insertCommitment(
  tx: Tx,
  c: { ownerId: number; clientId: number; kind: CommitmentKind; totalCents: number; at: Date },
): Promise<number> {
  const { rows } = await tx.query<{ id: string }>(
    `insert into commitment (owner_id, client_id, kind, status, total_cents, recorded_at)
     values ($1, $2, $3, 'active', $4, $5) returning id::text`,
    [c.ownerId, c.clientId, c.kind, c.totalCents, c.at],
  );
  return int(rows[0].id);
}

export async function insertCoverage(
  tx: Tx,
  commitmentId: number,
  clientId: number,
  covered: Array<{ receivableId: number; outstandingCents: number }>,
): Promise<void> {
  for (const r of covered) {
    await tx.query(
      `insert into commitment_receivable (commitment_id, receivable_id, client_id, commitment_status, outstanding_at_record_cents)
       values ($1, $2, $3, 'active', $4)`,
      [commitmentId, r.receivableId, clientId, r.outstandingCents],
    );
  }
}

export async function insertInstalments(
  tx: Tx,
  commitmentId: number,
  instalments: Array<{ dueDate: string; amountCents: number }>,
): Promise<void> {
  for (const [index, i] of instalments.entries()) {
    await tx.query(
      "insert into instalment (commitment_id, seq, due_date, amount_cents) values ($1, $2, $3::date, $4)",
      [commitmentId, index + 1, i.dueDate, i.amountCents],
    );
  }
}

export type CommitmentRecord = {
  id: number;
  ownerId: number;
  clientId: number;
  kind: CommitmentKind;
  status: CommitmentStatus;
  totalCents: number;
  recordedAt: Date;
  endedAt: Date | null;
  cancelReason: string | null;
};

export type InstalmentRecord = {
  commitmentId: number;
  seq: number;
  dueDate: string;
  amountCents: number;
  status: InstalmentStatus;
  paidAt: Date | null;
  missedAt: Date | null;
};

type CommitmentDbRow = {
  id: string; owner_id: string; client_id: string; kind: CommitmentKind; status: CommitmentStatus; total_cents: string;
  recorded_at: Date; ended_at: Date | null; cancel_reason: string | null;
};
type InstalmentDbRow = {
  commitment_id: string; seq: number; due_date: string; amount_cents: string; status: InstalmentStatus;
  paid_at: Date | null; missed_at: Date | null;
};


const toCommitment = (r: CommitmentDbRow): CommitmentRecord => ({
  id: int(r.id), ownerId: int(r.owner_id), clientId: int(r.client_id), kind: r.kind, status: r.status,
  totalCents: centsFromDb(r.total_cents), recordedAt: r.recorded_at, endedAt: r.ended_at, cancelReason: r.cancel_reason,
});
const toInstalment = (r: InstalmentDbRow): InstalmentRecord => ({
  commitmentId: int(r.commitment_id), seq: r.seq, dueDate: r.due_date, amountCents: centsFromDb(r.amount_cents),
  status: r.status, paidAt: r.paid_at, missedAt: r.missed_at,
});

export async function getCommitment(id: number): Promise<CommitmentRecord | null> {
  const { rows } = await pool.query<CommitmentDbRow>(`select id::text, owner_id::text, client_id::text, kind, status, total_cents::text, recorded_at, ended_at, cancel_reason from commitment where id = $1`, [id]);
  return rows[0] ? toCommitment(rows[0]) : null;
}

/** Locks the commitment for the rest of the transaction. With `skipLocked`, null also means someone else holds it. */
export async function lockCommitment(tx: Tx, id: number, opts: { skipLocked?: boolean } = {}): Promise<CommitmentRecord | null> {
  const { rows } = opts.skipLocked
    ? await tx.query<CommitmentDbRow>(
        `select id::text, owner_id::text, client_id::text, kind, status, total_cents::text, recorded_at, ended_at, cancel_reason from commitment where id = $1 for update skip locked`, [id])
    : await tx.query<CommitmentDbRow>(
        `select id::text, owner_id::text, client_id::text, kind, status, total_cents::text, recorded_at, ended_at, cancel_reason from commitment where id = $1 for update`, [id]);
  return rows[0] ? toCommitment(rows[0]) : null;
}

export async function listInstalments(tx: Tx | null, commitmentId: number): Promise<InstalmentRecord[]> {
  const { rows } = await (tx ?? pool).query<InstalmentDbRow>(
    `select commitment_id::text, seq, to_char(due_date, 'YYYY-MM-DD') as due_date, amount_cents::text, status, paid_at, missed_at from instalment where commitment_id = $1 order by seq`,
    [commitmentId],
  );
  return rows.map(toInstalment);
}

/** `from` is the old status; returns whether a row changed. */
export async function setInstalmentStatus(
  tx: Tx,
  key: { commitmentId: number; seq: number },
  from: InstalmentStatus[],
  to: InstalmentStatus,
  fields: { paidAt: Date | null; missedAt?: Date | null },
): Promise<boolean> {
  const result = await tx.query(
    `update instalment set status = $4, paid_at = $5, missed_at = case when $6::boolean then $7::timestamptz else missed_at end
      where commitment_id = $1 and seq = $2 and status = any($3::text[])`,
    [key.commitmentId, key.seq, from, to, fields.paidAt, fields.missedAt !== undefined, fields.missedAt ?? null],
  );
  return result.rowCount === 1;
}

/** `from` is the old status; the covered Receivables follow by the status cascade. Returns whether a row changed. */
export async function setCommitmentStatus(
  tx: Tx,
  id: number,
  from: CommitmentStatus,
  to: CommitmentStatus,
  fields: { endedAt: Date | null; cancelReason?: string | null },
): Promise<boolean> {
  const result = await tx.query(
    "update commitment set status = $3, ended_at = $4, cancel_reason = $5 where id = $1 and status = $2",
    [id, from, to, fields.endedAt, fields.cancelReason ?? null],
  );
  return result.rowCount === 1;
}

/** Ids of active commitments with an unpaid instalment older than `cutoffDate` (an Irish date), oldest first. */
export async function listDueForMissed(cutoffDate: string, limit: number): Promise<number[]> {
  const { rows } = await pool.query<{ id: string }>(
    `select c.id::text from commitment c
      where c.status = 'active'
        and exists (select 1 from instalment i where i.commitment_id = c.id and i.status = 'due' and i.due_date < $1::date)
      order by c.id limit $2`,
    [cutoffDate, limit],
  );
  return rows.map((r) => int(r.id));
}

export type CoveredReceivable = {
  receivableId: number;
  demandRef: string;
  unitId: number;
  outstandingAtRecordCents: number;
  outstandingNowCents: number;
};

export async function listCoveredReceivables(commitmentIds: number[]): Promise<Array<CoveredReceivable & { commitmentId: number }>> {
  if (commitmentIds.length === 0) return [];
  const { rows } = await pool.query<{
    commitment_id: string; receivable_id: string; demand_ref: string; unit_id: string; at_record: string; now_outstanding: string;
  }>(
    `select cr.commitment_id::text, cr.receivable_id::text, r.demand_ref, r.unit_id::text,
            cr.outstanding_at_record_cents::text as at_record, r.outstanding_cents::text as now_outstanding
       from commitment_receivable cr join receivable r on r.id = cr.receivable_id
      where cr.commitment_id = any($1::bigint[]) order by cr.commitment_id, r.due_date, r.demand_ref`,
    [commitmentIds],
  );
  return rows.map((r) => ({
    commitmentId: int(r.commitment_id), receivableId: int(r.receivable_id), demandRef: r.demand_ref, unitId: int(r.unit_id),
    outstandingAtRecordCents: centsFromDb(r.at_record), outstandingNowCents: centsFromDb(r.now_outstanding),
  }));
}

export async function listByOwner(ownerId: number): Promise<CommitmentRecord[]> {
  const { rows } = await pool.query<CommitmentDbRow>(
    `select id::text, owner_id::text, client_id::text, kind, status, total_cents::text, recorded_at, ended_at, cancel_reason from commitment where owner_id = $1 order by id desc`,
    [ownerId],
  );
  return rows.map(toCommitment);
}

export async function listInstalmentsOf(commitmentIds: number[]): Promise<InstalmentRecord[]> {
  if (commitmentIds.length === 0) return [];
  const { rows } = await pool.query<InstalmentDbRow>(
    `select commitment_id::text, seq, to_char(due_date, 'YYYY-MM-DD') as due_date, amount_cents::text, status, paid_at, missed_at from instalment where commitment_id = any($1::bigint[]) order by commitment_id, seq`,
    [commitmentIds],
  );
  return rows.map(toInstalment);
}

/** Units of the Receivables a commitment covers (whose current owners get the confirmation). */
export async function unitIdsOfCommitment(commitmentId: number): Promise<number[]> {
  const { rows } = await pool.query<{ unit_id: string }>(
    `select distinct r.unit_id::text from commitment_receivable cr join receivable r on r.id = cr.receivable_id
      where cr.commitment_id = $1`,
    [commitmentId],
  );
  return rows.map((r) => int(r.unit_id));
}

/** Receivables covered by another active commitment, among the given ones. */
export async function activelyCovered(tx: Tx, receivableIds: number[]): Promise<number[]> {
  if (receivableIds.length === 0) return [];
  const { rows } = await tx.query<{ receivable_id: string }>(
    "select receivable_id::text from commitment_receivable where receivable_id = any($1::bigint[]) and commitment_status = 'active'",
    [receivableIds],
  );
  return rows.map((r) => int(r.receivable_id));
}

/** The Receivables of the given ids with what the plan needs to check, locked. */
export async function lockReceivablesForPlan(
  tx: Tx,
  ids: number[],
): Promise<Array<{ id: number; clientId: number; unitId: number; outstandingCents: number; disputed: boolean }>> {
  if (ids.length === 0) return [];
  const { rows } = await tx.query<{ id: string; client_id: string; unit_id: string; outstanding_cents: string; disputed: boolean }>(
    `select id::text, client_id::text, unit_id::text, outstanding_cents::text, disputed
       from receivable where id = any($1::bigint[]) order by id for update`,
    [ids],
  );
  return rows.map((r) => ({
    id: int(r.id), clientId: int(r.client_id), unitId: int(r.unit_id), outstandingCents: centsFromDb(r.outstanding_cents), disputed: r.disputed,
  }));
}

/** The id of the Owner's active commitment at a Client, if any. */
export async function activeCommitmentId(ownerId: number, clientId: number): Promise<number | null> {
  const { rows } = await pool.query<{ id: string }>(
    "select id::text from commitment where owner_id = $1 and client_id = $2 and status = 'active'",
    [ownerId, clientId],
  );
  return rows[0] ? int(rows[0].id) : null;
}
