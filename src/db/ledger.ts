// Ledger reads for the import preview (clients, units, owners, receivables,
// staff overrides). Writes from the import commit are added with the commit.
import type { Tx } from "@/db/tx";
import type { Coverage } from "@/domain/balance";
import type { MergeSnapshot, OwnerHistory } from "@/domain/merge";
import { centsFromDb } from "@/domain/money";
import type { LedgerSnapshot, OverrideField, OverrideSnapshot } from "@/domain/reconcile";
import { pool } from "@/lib/db";

const int = (text: string): number => Number.parseInt(text, 10);

/** Everything `reconcile` needs to know about what is already in the ledger. Merged-away Owners are left out. */
export async function snapshotForReconcile(tx: Tx): Promise<LedgerSnapshot> {
  const clients = await tx.query<{ id: string; name: string; name_key: string }>(
    "select id::text, name, name_key from client order by id",
  );
  const developments = await tx.query<{ id: string; client_id: string; name: string; name_key: string }>(
    "select id::text, client_id::text, name, name_key from development order by id",
  );
  const units = await tx.query<{
    id: string; client_id: string; development_id: string; unit_ref: string; is_sold: boolean; archived: boolean;
  }>(
    `select id::text, client_id::text, development_id::text, unit_ref, is_sold, archived_at is not null as archived
       from unit order by id`,
  );
  const owners = await tx.query<{
    id: string; display_name: string; name_key: string; email: string | null; email_status: "valid" | "invalid" | "missing";
    phone: string | null; phone_status: "valid" | "invalid" | "missing";
    corr_address_1: string | null; corr_address_2: string | null; corr_town: string | null;
    corr_county: string | null; corr_postcode: string | null; dnc: boolean; deceased: boolean;
  }>(
    `select id::text, display_name, name_key, email, email_status, phone, phone_status,
            corr_address_1, corr_address_2, corr_town, corr_county, corr_postcode, dnc, deceased
       from owner where merged_into_owner_id is null order by id`,
  );
  const ownerships = await tx.query<{ unit_id: string; owner_id: string; file_position: number | null }>(
    `select o.unit_id::text, o.owner_id::text, o.file_position
       from unit_ownership o join owner w on w.id = o.owner_id
      where o.ended_at is null and w.merged_into_owner_id is null
      order by o.id`,
  );
  const endedOwnerships = await tx.query<{ unit_id: string; owner_id: string }>(
    `select o.unit_id::text, o.owner_id::text
       from unit_ownership o join owner w on w.id = o.owner_id
      where o.ended_at is not null and w.merged_into_owner_id is null
      order by o.ended_at desc, o.id desc`,
  );
  const receivables = await tx.query<{
    id: string; client_id: string; unit_id: string; demand_ref: string; demand_type: string; period: string | null;
    amount_cents: string; paid_cents: string; due_date: string; notes: string | null; disputed: boolean;
  }>(
    `select id::text, client_id::text, unit_id::text, demand_ref, demand_type, period,
            amount_cents::text, paid_cents::text, to_char(due_date, 'YYYY-MM-DD') as due_date, notes, disputed
       from receivable order by id`,
  );

  return {
    clients: clients.rows.map((r) => ({ id: int(r.id), name: r.name, nameKey: r.name_key })),
    developments: developments.rows.map((r) => ({ id: int(r.id), clientId: int(r.client_id), name: r.name, nameKey: r.name_key })),
    units: units.rows.map((r) => ({
      id: int(r.id), clientId: int(r.client_id), developmentId: int(r.development_id),
      unitRef: r.unit_ref, isSold: r.is_sold, archived: r.archived,
    })),
    owners: owners.rows.map((r) => {
      const parts = [r.corr_address_1, r.corr_address_2, r.corr_town, r.corr_county, r.corr_postcode];
      return {
        id: int(r.id), displayName: r.display_name, nameKey: r.name_key,
        email: r.email, emailStatus: r.email_status, phone: r.phone, phoneStatus: r.phone_status,
        address: parts.every((p) => p === null)
          ? null
          : { line1: parts[0] ?? "", line2: parts[1] ?? "", town: parts[2] ?? "", county: parts[3] ?? "", postcode: parts[4] ?? "" },
        dnc: r.dnc, deceased: r.deceased,
      };
    }),
    ownerships: ownerships.rows.map((r) => ({
      unitId: int(r.unit_id), ownerId: int(r.owner_id),
      filePosition: r.file_position === 1 || r.file_position === 2 ? r.file_position : null,
    })),
    endedOwnerships: endedOwnerships.rows.map((r) => ({ unitId: int(r.unit_id), ownerId: int(r.owner_id) })),
    receivables: receivables.rows.map((r) => ({
      id: int(r.id), clientId: int(r.client_id), unitId: int(r.unit_id), demandRef: r.demand_ref,
      demandType: r.demand_type, period: r.period, amountCents: centsFromDb(r.amount_cents),
      paidCents: centsFromDb(r.paid_cents), dueDate: r.due_date, notes: r.notes, disputed: r.disputed,
    })),
  };
}

/** Staff changes still in force (not superseded by a later file). */
export async function listCurrentOverrides(tx: Tx): Promise<OverrideSnapshot[]> {
  const { rows } = await tx.query<{
    id: string; owner_id: string | null; receivable_id: string | null; field: OverrideField;
    staff_value: unknown; file_value: unknown;
  }>(
    `select id::text, owner_id::text, receivable_id::text, field, staff_value, file_value
       from field_override where superseded_at is null order by id`,
  );
  return rows.map((r) => ({
    id: int(r.id),
    ownerId: r.owner_id === null ? null : int(r.owner_id),
    receivableId: r.receivable_id === null ? null : int(r.receivable_id),
    field: r.field,
    staffValue: r.staff_value,
    fileValue: r.file_value,
  }));
}

/** What exists for each Owner outside the ledger, and which Units they hold now: the input of `mergeBlockers`. */
export async function mergeSnapshot(tx: Tx): Promise<MergeSnapshot> {
  const history: Record<number, OwnerHistory> = {};
  const touch = (ownerId: number): OwnerHistory => (history[ownerId] ??= { messages: false, commitments: false, enrollments: false, quotas: false });
  const sources: Array<[keyof OwnerHistory, string]> = [
    ["messages", "select distinct owner_id::text as owner_id from message"],
    ["commitments", "select distinct owner_id::text as owner_id from commitment"],
    ["enrollments", "select distinct owner_id::text as owner_id from automation_enrollment"],
    ["quotas", "select distinct owner_id::text as owner_id from automation_daily_quota"],
  ];
  for (const [key, sql] of sources) {
    const { rows } = await tx.query<{ owner_id: string }>(sql);
    for (const r of rows) touch(int(r.owner_id))[key] = true;
  }
  const currentUnitIds: Record<number, number[]> = {};
  const { rows } = await tx.query<{ owner_id: string; unit_id: string }>(
    "select owner_id::text, unit_id::text from unit_ownership where ended_at is null",
  );
  for (const r of rows) (currentUnitIds[int(r.owner_id)] ??= []).push(int(r.unit_id));
  return { history, currentUnitIds };
}

// ---------------------------------------------------------------- writes (import commit)
// Identity columns (Unit Client + Ref, Receivable Client + Demand Ref) are never in an UPDATE (TBD-14).

export async function insertClient(tx: Tx, c: { name: string; nameKey: string; at: Date; batchId: number }): Promise<number> {
  const { rows } = await tx.query<{ id: string }>(
    "insert into client (name, name_key, created_at, created_batch_id) values ($1, $2, $3, $4) returning id::text",
    [c.name, c.nameKey, c.at, c.batchId],
  );
  return int(rows[0].id);
}

export async function insertDevelopment(
  tx: Tx,
  d: { clientId: number; name: string; nameKey: string; at: Date; batchId: number },
): Promise<number> {
  const { rows } = await tx.query<{ id: string }>(
    `insert into development (client_id, name, name_key, created_at, created_batch_id)
     values ($1, $2, $3, $4, $5) returning id::text`,
    [d.clientId, d.name, d.nameKey, d.at, d.batchId],
  );
  return int(rows[0].id);
}

export async function insertUnit(
  tx: Tx,
  u: { clientId: number; developmentId: number; unitRef: string; block: string | null; at: Date; batchId: number },
): Promise<number> {
  const { rows } = await tx.query<{ id: string }>(
    `insert into unit (client_id, development_id, unit_ref, block, created_at, created_batch_id)
     values ($1, $2, $3, $4, $5, $6) returning id::text`,
    [u.clientId, u.developmentId, u.unitRef, u.block, u.at, u.batchId],
  );
  return int(rows[0].id);
}

export async function setUnitSold(tx: Tx, unitId: number, note: string, at: Date): Promise<void> {
  await tx.query("update unit set is_sold = true, sold_note = $2, sold_at = $3 where id = $1", [unitId, note, at]);
}

export async function clearUnitSold(tx: Tx, unitId: number): Promise<void> {
  await tx.query("update unit set is_sold = false, sold_note = null, sold_at = null where id = $1", [unitId]);
}

export async function archiveUnit(tx: Tx, unitId: number, batchId: number, at: Date): Promise<void> {
  await tx.query("update unit set archived_at = $2, archived_batch_id = $3 where id = $1", [unitId, at, batchId]);
}

export async function unarchiveUnit(tx: Tx, unitId: number): Promise<void> {
  await tx.query("update unit set archived_at = null, archived_batch_id = null where id = $1", [unitId]);
}

export async function insertOwnership(
  tx: Tx,
  o: { unitId: number; ownerId: number; filePosition: 1 | 2; at: Date; batchId: number; resume?: boolean },
): Promise<"started" | "resumed" | null> {
  if (o.resume) {
    // The Owner had this Unit before: reopen their most recently ended ownership (rule 3).
    const r = await tx.query(
      `update unit_ownership set ended_at = null, ended_batch_id = null, file_position = $3
        where id = (select id from unit_ownership
                     where unit_id = $1 and owner_id = $2 and ended_at is not null
                     order by ended_at desc, id desc limit 1)
          and not exists (select 1 from unit_ownership where unit_id = $1 and owner_id = $2 and ended_at is null)`,
      [o.unitId, o.ownerId, o.filePosition],
    );
    if (r.rowCount === 1) return "resumed";
  }
  // Already a current owner (for instance after a merge moved the ownership): nothing to add.
  const r = await tx.query(
    `insert into unit_ownership (unit_id, owner_id, file_position, started_at, started_batch_id)
     values ($1, $2, $3, $4, $5)
     on conflict (unit_id, owner_id) where ended_at is null do nothing`,
    [o.unitId, o.ownerId, o.filePosition, o.at, o.batchId],
  );
  return r.rowCount === 1 ? "started" : null;
}

export async function endOwnership(tx: Tx, o: { unitId: number; ownerId: number; at: Date; batchId: number }): Promise<void> {
  await tx.query(
    `update unit_ownership set ended_at = $3, ended_batch_id = $4
      where unit_id = $1 and owner_id = $2 and ended_at is null`,
    [o.unitId, o.ownerId, o.at, o.batchId],
  );
}

export type ReceivableFields = {
  demandType: string;
  period: string | null;
  amountCents: number;
  paidCents: number;
  dueDate: string;
  notes: string | null;
};

export async function insertReceivable(
  tx: Tx,
  r: ReceivableFields & { clientId: number; unitId: number; demandRef: string; at: Date; batchId: number },
): Promise<number> {
  const { rows } = await tx.query<{ id: string }>(
    `insert into receivable
       (client_id, unit_id, demand_ref, demand_type, period, amount_cents, paid_cents, due_date, notes,
        created_batch_id, last_batch_id, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, $11, $11) returning id::text`,
    [r.clientId, r.unitId, r.demandRef, r.demandType, r.period, r.amountCents, r.paidCents, r.dueDate, r.notes, r.batchId, r.at],
  );
  return int(rows[0].id);
}

/** The file wins on these columns. `updated_at` only moves when something actually changed. */
export async function updateReceivableFromFile(
  tx: Tx,
  id: number,
  f: ReceivableFields & { at: Date; batchId: number },
): Promise<void> {
  await tx.query(
    `update receivable
        set updated_at = case when (demand_type, period, amount_cents, paid_cents, due_date, notes)
                                   is distinct from ($2::text, $3::text, $4::bigint, $5::bigint, $6::date, $7::text)
                              then $8::timestamptz else updated_at end,
            demand_type = $2, period = $3, amount_cents = $4, paid_cents = $5, due_date = $6, notes = $7,
            last_batch_id = $9
      where id = $1`,
    [id, f.demandType, f.period, f.amountCents, f.paidCents, f.dueDate, f.notes, f.at, f.batchId],
  );
}

export async function setReceivableDisputedFromNote(tx: Tx, id: number, note: string, at: Date): Promise<void> {
  await tx.query(
    `update receivable
        set disputed = true, disputed_source = 'note', disputed_note = $2, disputed_reason = null,
            disputed_changed_at = $3, updated_at = $3
      where id = $1`,
    [id, note, at],
  );
}

/** A newer file replaced these staff changes. */
export async function supersedeOverrides(tx: Tx, ids: number[], batchId: number, at: Date): Promise<void> {
  if (ids.length === 0) return;
  await tx.query(
    `update field_override set superseded_at = $2, superseded_batch_id = $3
      where id = any($1::bigint[]) and superseded_at is null`,
    [ids, at, batchId],
  );
}

// ---------------------------------------------------------------- staff changes and Owner views

export type ReceivableRecord = {
  id: number;
  clientId: number;
  unitId: number;
  demandRef: string;
  notes: string | null;
  disputed: boolean;
  disputedSource: "note" | "staff" | null;
  disputedNote: string | null;
  disputedReason: string | null;
};

type ReceivableDbRow = {
  id: string; client_id: string; unit_id: string; demand_ref: string; notes: string | null; disputed: boolean;
  disputed_source: "note" | "staff" | null; disputed_note: string | null; disputed_reason: string | null;
};

const toReceivableRecord = (r: ReceivableDbRow): ReceivableRecord => ({
  id: int(r.id), clientId: int(r.client_id), unitId: int(r.unit_id), demandRef: r.demand_ref, notes: r.notes,
  disputed: r.disputed, disputedSource: r.disputed_source, disputedNote: r.disputed_note, disputedReason: r.disputed_reason,
});

/** Reads one Receivable and locks it for the rest of the transaction. */
export async function lockReceivable(tx: Tx, id: number): Promise<ReceivableRecord | null> {
  const { rows } = await tx.query<ReceivableDbRow>(`select id::text, client_id::text, unit_id::text, demand_ref, notes, disputed, disputed_source, disputed_note, disputed_reason
       from receivable where id = $1 for update`, [id]);
  return rows[0] ? toReceivableRecord(rows[0]) : null;
}

/** Staff set or clear the dispute. Setting needs a reason (kept as the source); clearing drops the marker. */
export async function setReceivableDisputedByStaff(
  tx: Tx,
  id: number,
  change: { disputed: true; reason: string; at: Date } | { disputed: false; at: Date },
): Promise<ReceivableRecord> {
  const { rows } = await tx.query<ReceivableDbRow>(
    `update receivable
        set disputed = $2,
            disputed_source = case when $2 then 'staff' else null end,
            disputed_note = null,
            disputed_reason = $3,
            disputed_changed_at = case when $2 then $4::timestamptz else null end,
            updated_at = $4
      where id = $1
      returning id::text, client_id::text, unit_id::text, demand_ref, notes, disputed, disputed_source, disputed_note,
                disputed_reason`,
    [id, change.disputed, change.disputed ? change.reason : null, change.at],
  );
  return toReceivableRecord(rows[0]);
}

/** Owners who currently hold a Unit (merged-away Owners hold none). */
export async function currentOwnerIdsOfUnit(tx: Tx, unitId: number): Promise<number[]> {
  const { rows } = await tx.query<{ owner_id: string }>(
    `select o.owner_id::text from unit_ownership o join owner w on w.id = o.owner_id
      where o.unit_id = $1 and o.ended_at is null and w.merged_into_owner_id is null order by o.id`,
    [unitId],
  );
  return rows.map((r) => int(r.owner_id));
}

export type OwnershipRow = {
  ownerId: number;
  unitId: number;
  endedAt: Date | null;
  unitRef: string;
  block: string | null;
  isSold: boolean;
  soldNote: string | null;
  archived: boolean;
  developmentName: string;
  clientId: number;
  clientName: string;
};

/** The Units of the given Owners (all Owners when `ownerIds` is null), current and ended relationships alike. */
export async function listOwnerships(ownerIds: number[] | null): Promise<OwnershipRow[]> {
  const { rows } = await pool.query<{
    owner_id: string; unit_id: string; ended_at: Date | null; unit_ref: string; block: string | null; is_sold: boolean;
    sold_note: string | null; archived: boolean; development_name: string; client_id: string; client_name: string;
  }>(
    `select o.owner_id::text, o.unit_id::text, o.ended_at, u.unit_ref, u.block, u.is_sold, u.sold_note,
            u.archived_at is not null as archived, d.name as development_name, u.client_id::text, c.name as client_name
       from unit_ownership o
       join unit u on u.id = o.unit_id
       join development d on d.id = u.development_id
       join client c on c.id = u.client_id
      where ($1::bigint[] is null or o.owner_id = any($1::bigint[]))
      order by c.name, d.name, u.unit_ref, o.id`,
    [ownerIds],
  );
  return rows.map((r) => ({
    ownerId: int(r.owner_id), unitId: int(r.unit_id), endedAt: r.ended_at, unitRef: r.unit_ref, block: r.block,
    isSold: r.is_sold, soldNote: r.sold_note, archived: r.archived, developmentName: r.development_name,
    clientId: int(r.client_id), clientName: r.client_name,
  }));
}

export type UnitReceivableRow = {
  id: number;
  unitId: number;
  clientId: number;
  demandRef: string;
  demandType: string;
  period: string | null;
  dueDate: string;
  amountCents: number;
  paidCents: number;
  outstandingCents: number;
  disputed: boolean;
  disputedSource: "note" | "staff" | null;
  disputedNote: string | null;
  disputedReason: string | null;
  notes: string | null;
};

export async function listReceivablesOfUnits(unitIds: number[]): Promise<UnitReceivableRow[]> {
  if (unitIds.length === 0) return [];
  const { rows } = await pool.query<{
    id: string; unit_id: string; client_id: string; demand_ref: string; demand_type: string; period: string | null;
    due_date: string; amount_cents: string; paid_cents: string; outstanding_cents: string; disputed: boolean;
    disputed_source: "note" | "staff" | null; disputed_note: string | null; disputed_reason: string | null; notes: string | null;
  }>(
    `select id::text, unit_id::text, client_id::text, demand_ref, demand_type, period,
            to_char(due_date, 'YYYY-MM-DD') as due_date, amount_cents::text, paid_cents::text, outstanding_cents::text,
            disputed, disputed_source, disputed_note, disputed_reason, notes
       from receivable where unit_id = any($1::bigint[]) order by due_date, demand_ref`,
    [unitIds],
  );
  return rows.map((r) => ({
    id: int(r.id), unitId: int(r.unit_id), clientId: int(r.client_id), demandRef: r.demand_ref, demandType: r.demand_type,
    period: r.period, dueDate: r.due_date, amountCents: centsFromDb(r.amount_cents), paidCents: centsFromDb(r.paid_cents),
    outstandingCents: centsFromDb(r.outstanding_cents), disputed: r.disputed, disputedSource: r.disputed_source,
    disputedNote: r.disputed_note, disputedReason: r.disputed_reason, notes: r.notes,
  }));
}

/** Commitments that cover the given Receivables, with the outstanding at the time they were recorded. */
export async function listCoverage(receivableIds: number[]): Promise<Coverage[]> {
  if (receivableIds.length === 0) return [];
  const { rows } = await pool.query<{
    receivable_id: string; commitment_id: string; commitment_status: Coverage["commitmentStatus"]; outstanding_at_record_cents: string;
  }>(
    `select receivable_id::text, commitment_id::text, commitment_status, outstanding_at_record_cents::text
       from commitment_receivable where receivable_id = any($1::bigint[]) order by commitment_id`,
    [receivableIds],
  );
  return rows.map((r) => ({
    receivableId: int(r.receivable_id), commitmentId: int(r.commitment_id), commitmentStatus: r.commitment_status,
    outstandingAtRecordCents: centsFromDb(r.outstanding_at_record_cents),
  }));
}

/** Who else holds each Unit now, for showing joint owners. */
export async function listCoOwners(unitIds: number[]): Promise<Array<{ unitId: number; ownerId: number; name: string }>> {
  if (unitIds.length === 0) return [];
  const { rows } = await pool.query<{ unit_id: string; owner_id: string; display_name: string }>(
    `select o.unit_id::text, o.owner_id::text, w.display_name
       from unit_ownership o join owner w on w.id = o.owner_id
      where o.unit_id = any($1::bigint[]) and o.ended_at is null and w.merged_into_owner_id is null
      order by o.unit_id, o.file_position nulls last, o.id`,
    [unitIds],
  );
  return rows.map((r) => ({ unitId: int(r.unit_id), ownerId: int(r.owner_id), name: r.display_name }));
}
