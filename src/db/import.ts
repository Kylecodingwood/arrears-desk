// SQL for import batches, their rows, staff decisions and merge suggestions.
// Writes that move a batch carry the old status in the WHERE clause; zero rows
// changed means someone else moved it first (ConflictError).
import { expectOneRow, type Tx } from "@/db/tx";
import { statusesBefore, type BatchStatus } from "@/domain/importBatch";
import type { MergeEvidence } from "@/domain/merge";
import type {
  Cleaning, ColumnMapping, Decision, DecisionKind, PrevRow, RowOutcome, SkipReason, StoredSuggestion,
} from "@/domain/reconcile";

const int = (text: string): number => Number.parseInt(text, 10);

export type DbDateFormat = "DMY" | "MDY";

export type BatchRecord = {
  id: number;
  fileName: string;
  fileSha256: string;
  fileContent: string;
  rowCount: number;
  status: BatchStatus;
  columnMapping: ColumnMapping | null;
  dateFormat: DbDateFormat | null;
  dateFormatEvidence: unknown;
  previewFingerprint: string | null;
  summary: unknown;
  createdAt: Date;
  committedAt: Date | null;
};

type BatchDbRow = {
  id: string; file_name: string; file_sha256: string; file_content: string; row_count: number; status: BatchStatus;
  column_mapping: ColumnMapping | null; date_format: DbDateFormat | null; date_format_evidence: unknown;
  preview_fingerprint: string | null; summary: unknown; created_at: Date; committed_at: Date | null;
};

function toBatch(r: BatchDbRow): BatchRecord {
  return {
    id: int(r.id), fileName: r.file_name, fileSha256: r.file_sha256, fileContent: r.file_content,
    rowCount: r.row_count, status: r.status, columnMapping: r.column_mapping, dateFormat: r.date_format,
    dateFormatEvidence: r.date_format_evidence, previewFingerprint: r.preview_fingerprint, summary: r.summary,
    createdAt: r.created_at, committedAt: r.committed_at,
  };
}

export async function insertBatch(
  tx: Tx,
  b: { fileName: string; sha256: string; content: string; rowCount: number; createdAt: Date },
): Promise<number> {
  const { rows } = await tx.query<{ id: string }>(
    `insert into import_batch (file_name, file_sha256, file_content, row_count, status, created_at)
     values ($1, $2, $3, $4, 'uploaded', $5) returning id::text`,
    [b.fileName, b.sha256, b.content, b.rowCount, b.createdAt],
  );
  return int(rows[0].id);
}

/** The batch, locked until the transaction ends so that concurrent edits queue up. */
export async function getBatch(tx: Tx, id: number): Promise<BatchRecord | null> {
  const { rows } = await tx.query<BatchDbRow>(`select id::text, file_name, file_sha256, file_content, row_count, status, column_mapping,
            date_format, date_format_evidence, preview_fingerprint, summary, created_at, committed_at
       from import_batch where id = $1 for update`, [id]);
  return rows[0] ? toBatch(rows[0]) : null;
}

/** When the most recent committed batch with the same file content was committed. */
export async function lastCommittedAtForSha(tx: Tx, sha256: string): Promise<Date | null> {
  const { rows } = await tx.query<{ committed_at: Date }>(
    `select committed_at from import_batch
      where file_sha256 = $1 and status = 'committed' order by committed_at desc limit 1`,
    [sha256],
  );
  return rows[0]?.committed_at ?? null;
}

export async function markMapped(
  tx: Tx,
  id: number,
  f: { columnMapping: ColumnMapping; dateFormat: DbDateFormat; evidence: unknown; at: Date },
): Promise<void> {
  const r = await tx.query(
    `update import_batch
        set status = 'mapped', column_mapping = $2, date_format = $3, date_format_evidence = $4, mapped_at = $5,
            preview_fingerprint = null, previewed_at = null, summary = null
      where id = $1 and status = any($6)`,
    [id, JSON.stringify(f.columnMapping), f.dateFormat, JSON.stringify(f.evidence), f.at, statusesBefore("mapped")],
  );
  expectOneRow(r.rowCount, "import batch mapping");
}

export async function markPreviewed(
  tx: Tx,
  id: number,
  f: { fingerprint: string; summary: unknown; at: Date },
): Promise<void> {
  const r = await tx.query(
    `update import_batch
        set status = 'previewed', preview_fingerprint = $2, summary = $3, previewed_at = $4
      where id = $1 and status = any($5)`,
    [id, f.fingerprint, JSON.stringify(f.summary), f.at, statusesBefore("previewed")],
  );
  expectOneRow(r.rowCount, "import batch preview");
}

export async function markCancelled(tx: Tx, id: number, at: Date): Promise<void> {
  const r = await tx.query(
    "update import_batch set status = 'cancelled', cancelled_at = $2 where id = $1 and status = any($3)",
    [id, at, statusesBefore("cancelled")],
  );
  expectOneRow(r.rowCount, "import batch cancel");
}

export type BatchListItem = {
  id: number; fileName: string; status: BatchStatus; rowCount: number; summary: unknown;
  createdAt: Date; committedAt: Date | null;
};

export async function listBatches(tx: Tx): Promise<BatchListItem[]> {
  const { rows } = await tx.query<BatchDbRow>(
    `select id::text, file_name, file_sha256, file_content, row_count, status, column_mapping,
            date_format, date_format_evidence, preview_fingerprint, summary, created_at, committed_at
       from import_batch order by created_at desc, id desc`,
  );
  return rows.map(toBatch).map((b) => ({
    id: b.id, fileName: b.fileName, status: b.status, rowCount: b.rowCount, summary: b.summary,
    createdAt: b.createdAt, committedAt: b.committedAt,
  }));
}

// ---------------------------------------------------------------- rows

export type RowRecord = {
  rowNumber: number;
  rawCells: string[];
  clientKey: string | null;
  unitRefKey: string | null;
  demandRefKey: string | null;
  normalized: Record<string, unknown> | null;
  outcome: RowOutcome;
  cleanings: Cleaning[];
  skipReasons: SkipReason[];
};

/** Replace every row of a batch that has not been committed. */
export async function replaceRows(tx: Tx, batchId: number, rows: RowRecord[]): Promise<void> {
  await tx.query("delete from import_row where batch_id = $1", [batchId]);
  for (const r of rows) {
    await tx.query(
      `insert into import_row
         (batch_id, row_number, raw_cells, client_key, unit_ref_key, demand_ref_key, normalized, outcome, cleanings, skip_reasons)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        batchId, r.rowNumber, JSON.stringify(r.rawCells), r.clientKey, r.unitRefKey, r.demandRefKey,
        r.normalized === null ? null : JSON.stringify(r.normalized), r.outcome,
        JSON.stringify(r.cleanings), JSON.stringify(r.skipReasons),
      ],
    );
  }
}

export async function deleteRows(tx: Tx, batchId: number): Promise<void> {
  await tx.query("delete from import_row where batch_id = $1", [batchId]);
}

/**
 * The notes the last committed file gave for each Demand Ref (skipped rows
 * included), read from the stored cells through that batch's own mapping.
 */
export async function lastCommittedRowsByDemandRef(tx: Tx): Promise<PrevRow[]> {
  const { rows } = await tx.query<{ client_key: string; demand_ref_key: string; notes: string | null }>(
    `select distinct on (r.client_key, r.demand_ref_key)
            r.client_key, r.demand_ref_key,
            r.raw_cells ->> (b.column_mapping ->> 'notes')::int as notes
       from import_row r join import_batch b on b.id = r.batch_id
      where b.status = 'committed' and r.client_key is not null and r.demand_ref_key is not null
        and b.column_mapping ? 'notes'
      order by r.client_key, r.demand_ref_key, b.committed_at desc, r.row_number desc`,
  );
  return rows.map((r) => ({ clientKey: r.client_key, demandRef: r.demand_ref_key, notes: r.notes ?? "" }));
}

// ---------------------------------------------------------------- decisions

export async function deleteDecisions(tx: Tx, batchId: number): Promise<void> {
  await tx.query("delete from import_decision where batch_id = $1", [batchId]);
}

export async function upsertDecision(
  tx: Tx,
  d: { batchId: number; kind: DecisionKind; subjectKey: string; choice: unknown; at: Date },
): Promise<void> {
  await tx.query(
    `insert into import_decision (batch_id, kind, subject_key, choice, decided_at)
     values ($1, $2, $3, $4, $5)
     on conflict (batch_id, kind, subject_key) do update set choice = excluded.choice, decided_at = excluded.decided_at`,
    [d.batchId, d.kind, d.subjectKey, JSON.stringify(d.choice), d.at],
  );
}

export async function listDecisions(tx: Tx, batchId: number): Promise<Decision[]> {
  const { rows } = await tx.query<{ kind: DecisionKind; subject_key: string; choice: unknown }>(
    "select kind, subject_key, choice from import_decision where batch_id = $1 order by id",
    [batchId],
  );
  return rows.map((r) => ({ kind: r.kind, subjectKey: r.subject_key, choice: r.choice }));
}

// ---------------------------------------------------------------- merge suggestions

export async function upsertSuggestion(
  tx: Tx,
  s: {
    nameKey: string; anchorA: string; anchorB: string; evidence: MergeEvidence;
    ownerAId: number | null; ownerBId: number | null; batchId: number;
  },
): Promise<void> {
  await tx.query(
    `insert into merge_suggestion
       (name_key, anchor_a, anchor_b, evidence, owner_a_id, owner_b_id, first_batch_id, last_seen_batch_id)
     values ($1, $2, $3, $4, $5, $6, $7, $7)
     on conflict (anchor_a, anchor_b) do update
       set last_seen_batch_id = excluded.last_seen_batch_id, evidence = excluded.evidence,
           owner_a_id = excluded.owner_a_id, owner_b_id = excluded.owner_b_id`,
    [s.nameKey, s.anchorA, s.anchorB, JSON.stringify(s.evidence), s.ownerAId, s.ownerBId, s.batchId],
  );
}

export async function listSuggestions(tx: Tx): Promise<StoredSuggestion[]> {
  const { rows } = await tx.query<{
    id: string; name_key: string; anchor_a: string; anchor_b: string; decision: StoredSuggestion["decision"];
  }>("select id::text, name_key, anchor_a, anchor_b, decision from merge_suggestion order by id");
  return rows.map((r) => ({ id: int(r.id), nameKey: r.name_key, anchorA: r.anchor_a, anchorB: r.anchor_b, decision: r.decision }));
}

export type SuggestionOwners = StoredSuggestion & { ownerAId: number | null; ownerBId: number | null };

type SuggestionOwnersRow = {
  id: string; name_key: string; anchor_a: string; anchor_b: string; decision: StoredSuggestion["decision"];
  owner_a_id: string | null; owner_b_id: string | null;
};

function toSuggestionOwners(r: SuggestionOwnersRow): SuggestionOwners {
  return {
    id: int(r.id), nameKey: r.name_key, anchorA: r.anchor_a, anchorB: r.anchor_b, decision: r.decision,
    ownerAId: r.owner_a_id === null ? null : int(r.owner_a_id),
    ownerBId: r.owner_b_id === null ? null : int(r.owner_b_id),
  };
}

export async function suggestionById(tx: Tx, id: number): Promise<SuggestionOwners | null> {
  const { rows } = await tx.query<SuggestionOwnersRow>(
    `select id::text, name_key, anchor_a, anchor_b, decision, owner_a_id::text, owner_b_id::text
       from merge_suggestion where id = $1 for update`,
    [id],
  );
  return rows[0] ? toSuggestionOwners(rows[0]) : null;
}

/** A whole name group: the pending suggestions, plus those already answered in this batch so staff can change their mind. */
export async function suggestionsByName(tx: Tx, nameKey: string, batchId: number): Promise<SuggestionOwners[]> {
  const { rows } = await tx.query<SuggestionOwnersRow>(
    `select id::text, name_key, anchor_a, anchor_b, decision, owner_a_id::text, owner_b_id::text
       from merge_suggestion
      where name_key = $1 and (decision = 'pending' or decided_batch_id = $2)
      order by id for update`,
    [nameKey, batchId],
  );
  return rows.map(toSuggestionOwners);
}

export async function decideSuggestions(
  tx: Tx,
  ids: number[],
  decision: StoredSuggestion["decision"],
  batchId: number,
  at: Date,
): Promise<void> {
  await tx.query(
    `update merge_suggestion
        set decision = $2::text,
            decided_at = case when $2::text = 'pending' then null else $3::timestamptz end,
            decided_batch_id = case when $2::text = 'pending' then null else $4::bigint end
      where id = any($1::bigint[])`,
    [ids, decision, at, batchId],
  );
}

// ---------------------------------------------------------------- commit

/** Only one batch is committed at a time; the lock is released when the transaction ends. */
export async function advisoryLockImport(tx: Tx): Promise<void> {
  await tx.query("select pg_advisory_xact_lock(hashtext('import.commit'))");
}

export async function markCommitted(tx: Tx, id: number, f: { summary: unknown; at: Date }): Promise<void> {
  const r = await tx.query(
    `update import_batch
        set status = 'committed', committed_at = $2,
            summary = coalesce(summary, '{}'::jsonb) || jsonb_build_object('commit', $3::jsonb)
      where id = $1 and status = any($4)`,
    [id, f.at, JSON.stringify(f.summary), statusesBefore("committed")],
  );
  expectOneRow(r.rowCount, "import batch commit");
}

/** Point every stored row that was not skipped at the Receivable its Demand Ref now names. */
export async function linkRowsToReceivables(tx: Tx, batchId: number): Promise<void> {
  await tx.query(
    `update import_row r set receivable_id = rc.id
       from receivable rc join client c on c.id = rc.client_id
      where r.batch_id = $1 and r.outcome <> 'skipped'
        and c.name_key = r.client_key and rc.demand_ref = r.demand_ref_key
        and exists (select 1 from import_batch b where b.id = $1 and b.status = 'previewed')`,
    [batchId],
  );
}

export type SkippedRow = { rowNumber: number; rawCells: string[]; skipReasons: SkipReason[] };

export async function listSkippedRows(tx: Tx, batchId: number): Promise<SkippedRow[]> {
  const { rows } = await tx.query<{ row_number: number; raw_cells: string[]; skip_reasons: SkipReason[] }>(
    "select row_number, raw_cells, skip_reasons from import_row where batch_id = $1 and outcome = 'skipped' order by row_number",
    [batchId],
  );
  return rows.map((r) => ({ rowNumber: r.row_number, rawCells: r.raw_cells, skipReasons: r.skip_reasons }));
}
