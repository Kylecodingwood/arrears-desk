// SQL for Owners written by the import commit: create, contact details,
// flags from notes, and merging one Owner into another.
import type { Tx } from "@/db/tx";
import type { Address, FieldWrite } from "@/domain/reconcile";
import { pool } from "@/lib/db";

const int = (text: string): number => Number.parseInt(text, 10);

function addressValues(a: FieldWrite["address"]): Array<string | null> {
  if (!a) return [null, null, null, null, null];
  return [a.line1, a.line2, a.town, a.county, a.postcode].map((p) => (p.trim() === "" ? null : p));
}

export async function insertOwner(
  tx: Tx,
  o: { displayName: string; nameKey: string; email: FieldWrite; phone: FieldWrite; address: FieldWrite; at: Date; batchId: number },
): Promise<number> {
  const { rows } = await tx.query<{ id: string }>(
    `insert into owner
       (display_name, name_key, email, email_raw, email_status, phone, phone_raw, phone_status,
        corr_address_1, corr_address_2, corr_town, corr_county, corr_postcode,
        created_at, updated_at, created_batch_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14, $15) returning id::text`,
    [
      o.displayName, o.nameKey, o.email.value, o.email.raw, o.email.status, o.phone.value, o.phone.raw, o.phone.status,
      ...addressValues(o.address.address), o.at, o.batchId,
    ],
  );
  return int(rows[0].id);
}

/** Only the fields present are written; the rest keep what the Owner has. */
export async function updateOwnerContact(
  tx: Tx,
  id: number,
  f: { email?: FieldWrite; phone?: FieldWrite; address?: FieldWrite },
  at: Date,
): Promise<void> {
  const e = f.email;
  const ph = f.phone;
  const ad = addressValues(f.address?.address ?? null);
  await tx.query(
    `update owner set
       email = case when $2 then $3 else email end,
       email_raw = case when $2 then $4 else email_raw end,
       email_status = case when $2 then $5 else email_status end,
       phone = case when $6 then $7 else phone end,
       phone_raw = case when $6 then $8 else phone_raw end,
       phone_status = case when $6 then $9 else phone_status end,
       corr_address_1 = case when $10 then $11 else corr_address_1 end,
       corr_address_2 = case when $10 then $12 else corr_address_2 end,
       corr_town = case when $10 then $13 else corr_town end,
       corr_county = case when $10 then $14 else corr_county end,
       corr_postcode = case when $10 then $15 else corr_postcode end,
       updated_at = $16
     where id = $1`,
    [
      id, e !== undefined, e?.value ?? null, e?.raw ?? null, e?.status ?? null,
      ph !== undefined, ph?.value ?? null, ph?.raw ?? null, ph?.status ?? null,
      f.address !== undefined, ...ad, at,
    ],
  );
}

export async function setOwnerDncFromNote(tx: Tx, id: number, note: string, at: Date): Promise<void> {
  await tx.query(
    `update owner set dnc = true, dnc_source = 'note', dnc_note = $2, dnc_reason = null, dnc_changed_at = $3, updated_at = $3
      where id = $1`,
    [id, note, at],
  );
}

/** Deceased also pauses automated email (unless it is already paused for another reason). */
export async function setOwnerDeceasedFromNote(tx: Tx, id: number, note: string, at: Date): Promise<void> {
  await tx.query(
    `update owner
        set deceased = true, deceased_note = $2,
            automation_paused_reason = case when automation_paused then automation_paused_reason else 'deceased' end,
            automation_paused_at = case when automation_paused then automation_paused_at else $3::timestamptz end,
            automation_paused = true, updated_at = $3
      where id = $1`,
    [id, note, at],
  );
}

export async function suggestionIdByAnchors(tx: Tx, anchorA: string, anchorB: string): Promise<number | null> {
  const { rows } = await tx.query<{ id: string }>(
    "select id::text from merge_suggestion where anchor_a = $1 and anchor_b = $2",
    [anchorA, anchorB],
  );
  return rows[0] ? int(rows[0].id) : null;
}

/**
 * Fold `absorbId` into `keepId`: its UnitOwnerships and live staff changes move
 * over, do-not-contact / deceased / paused carry over (either side true stays
 * true), then it is marked merged. Timeline events stay where they are. The
 * caller has already checked that the absorbed Owner has no messages,
 * commitments, enrollments or quota rows, so there is no reply-stop to carry.
 */
export async function mergeOwners(
  tx: Tx,
  m: { keepId: number; absorbId: number; suggestionId: number; at: Date; batchId: number },
): Promise<void> {
  await tx.query("update unit_ownership set owner_id = $1 where owner_id = $2", [m.keepId, m.absorbId]);
  // A live change on the same field on both sides: the kept Owner's stays, the other ends.
  await tx.query(
    `update field_override a set superseded_at = $3, superseded_batch_id = $4
      where a.owner_id = $2 and a.superseded_at is null
        and exists (select 1 from field_override k
                     where k.owner_id = $1 and k.field = a.field and k.superseded_at is null)`,
    [m.keepId, m.absorbId, m.at, m.batchId],
  );
  await tx.query("update field_override set owner_id = $1 where owner_id = $2 and superseded_at is null", [m.keepId, m.absorbId]);
  await tx.query(
    `update owner k
        set dnc = k.dnc or a.dnc,
            dnc_source = case when k.dnc then k.dnc_source else a.dnc_source end,
            dnc_note = case when k.dnc then k.dnc_note else a.dnc_note end,
            dnc_reason = case when k.dnc then k.dnc_reason else a.dnc_reason end,
            dnc_changed_at = case when k.dnc then k.dnc_changed_at else a.dnc_changed_at end,
            deceased = k.deceased or a.deceased,
            deceased_note = case when k.deceased then k.deceased_note else a.deceased_note end,
            automation_paused = k.automation_paused or a.automation_paused,
            automation_paused_reason = case when k.automation_paused then k.automation_paused_reason else a.automation_paused_reason end,
            automation_paused_at = case when k.automation_paused then k.automation_paused_at else a.automation_paused_at end,
            updated_at = $3
       from owner a
      where k.id = $1 and a.id = $2`,
    [m.keepId, m.absorbId, m.at],
  );
  await tx.query(
    "update owner set merged_into_owner_id = $1, merged_by_suggestion_id = $3, merged_at = $4, updated_at = $4 where id = $2",
    [m.keepId, m.absorbId, m.suggestionId, m.at],
  );
}

// ---------------------------------------------------------------- staff changes and Owner views

export type OwnerRecord = {
  id: number;
  displayName: string;
  email: string | null;
  emailRaw: string | null;
  emailStatus: "valid" | "invalid" | "missing";
  phone: string | null;
  phoneRaw: string | null;
  phoneStatus: "valid" | "invalid" | "missing";
  address: Address | null;
  dnc: boolean;
  dncSource: "note" | "staff" | null;
  dncNote: string | null;
  dncReason: string | null;
  deceased: boolean;
  deceasedNote: string | null;
  automationPaused: boolean;
  automationPausedReason: "staff" | "deceased" | null;
  stoppedByReplyAt: Date | null;
  mergedIntoOwnerId: number | null;
};

type OwnerDbRow = {
  id: string; display_name: string; email: string | null; email_raw: string | null; email_status: OwnerRecord["emailStatus"];
  phone: string | null; phone_raw: string | null; phone_status: OwnerRecord["phoneStatus"];
  corr_address_1: string | null; corr_address_2: string | null; corr_town: string | null; corr_county: string | null;
  corr_postcode: string | null; dnc: boolean; dnc_source: "note" | "staff" | null; dnc_note: string | null;
  dnc_reason: string | null; deceased: boolean; deceased_note: string | null; automation_paused: boolean;
  automation_paused_reason: "staff" | "deceased" | null; stopped_by_reply_at: Date | null; merged_into_owner_id: string | null;
};

function toOwnerRecord(r: OwnerDbRow): OwnerRecord {
  const parts = [r.corr_address_1, r.corr_address_2, r.corr_town, r.corr_county, r.corr_postcode];
  return {
    id: int(r.id), displayName: r.display_name, email: r.email, emailRaw: r.email_raw, emailStatus: r.email_status,
    phone: r.phone, phoneRaw: r.phone_raw, phoneStatus: r.phone_status,
    address: parts.every((p) => p === null)
      ? null
      : { line1: parts[0] ?? "", line2: parts[1] ?? "", town: parts[2] ?? "", county: parts[3] ?? "", postcode: parts[4] ?? "" },
    dnc: r.dnc, dncSource: r.dnc_source, dncNote: r.dnc_note, dncReason: r.dnc_reason,
    deceased: r.deceased, deceasedNote: r.deceased_note,
    automationPaused: r.automation_paused, automationPausedReason: r.automation_paused_reason,
    stoppedByReplyAt: r.stopped_by_reply_at,
    mergedIntoOwnerId: r.merged_into_owner_id === null ? null : int(r.merged_into_owner_id),
  };
}

/** Reads one Owner and locks the row for the rest of the transaction. */
export async function lockOwner(tx: Tx, id: number): Promise<OwnerRecord | null> {
  const { rows } = await tx.query<OwnerDbRow>(
    `select id::text, display_name, email, email_raw, email_status, phone, phone_raw, phone_status,
            corr_address_1, corr_address_2, corr_town, corr_county, corr_postcode, dnc, dnc_source, dnc_note, dnc_reason,
            deceased, deceased_note, automation_paused, automation_paused_reason, stopped_by_reply_at, merged_into_owner_id::text
       from owner where id = $1 for update`,
    [id],
  );
  return rows[0] ? toOwnerRecord(rows[0]) : null;
}

/** One Owner (merged or not), or every Owner not merged into another when `id` is null. */
async function readOwners(id: number | null): Promise<OwnerRecord[]> {
  const { rows } = await pool.query<OwnerDbRow>(
    `select id::text, display_name, email, email_raw, email_status, phone, phone_raw, phone_status,
            corr_address_1, corr_address_2, corr_town, corr_county, corr_postcode, dnc, dnc_source, dnc_note, dnc_reason,
            deceased, deceased_note, automation_paused, automation_paused_reason, stopped_by_reply_at, merged_into_owner_id::text
       from owner
      where ($1::bigint is not null and id = $1) or ($1::bigint is null and merged_into_owner_id is null)
      order by display_name, id`,
    [id],
  );
  return rows.map(toOwnerRecord);
}

export async function getOwnerRecord(id: number): Promise<OwnerRecord | null> {
  return (await readOwners(id))[0] ?? null;
}

/** Every Owner that has not been merged into another. */
export async function listOwnerRecords(): Promise<OwnerRecord[]> {
  return readOwners(null);
}

/** Staff turn do-not-contact on (a reason is required) or off. */
export async function setOwnerDncByStaff(
  tx: Tx,
  id: number,
  change: { dnc: true; reason: string; at: Date } | { dnc: false; at: Date },
): Promise<void> {
  await tx.query(
    `update owner
        set dnc = $2,
            dnc_source = case when $2 then 'staff' else null end,
            dnc_note = null,
            dnc_reason = $3,
            dnc_changed_at = case when $2 then $4::timestamptz else null end,
            updated_at = $4
      where id = $1`,
    [id, change.dnc, change.dnc ? change.reason : null, change.at],
  );
}

export async function pauseOwnerAutomations(tx: Tx, id: number, at: Date): Promise<void> {
  await tx.query(
    `update owner set automation_paused = true, automation_paused_reason = 'staff', automation_paused_at = $2, updated_at = $2
      where id = $1`,
    [id, at],
  );
}

/** Clears the staff pause and the stop caused by a reply. */
export async function clearOwnerAutomationStops(tx: Tx, id: number, at: Date): Promise<void> {
  await tx.query(
    `update owner
        set automation_paused = false, automation_paused_reason = null, automation_paused_at = null,
            stopped_by_reply_at = null, stopped_by_reply_message_id = null, updated_at = $2
      where id = $1`,
    [id, at],
  );
}

export type CurrentOverride = { id: number; staffValue: unknown; fileValue: unknown };

export async function findCurrentOverride(
  tx: Tx,
  target: { ownerId: number } | { receivableId: number },
  field: string,
): Promise<CurrentOverride | null> {
  const { rows } = await tx.query<{ id: string; staff_value: unknown; file_value: unknown }>(
    `select id::text, staff_value, file_value from field_override
      where owner_id is not distinct from $1 and receivable_id is not distinct from $2
        and field = $3 and superseded_at is null for update`,
    ["ownerId" in target ? target.ownerId : null, "receivableId" in target ? target.receivableId : null, field],
  );
  return rows[0] ? { id: int(rows[0].id), staffValue: rows[0].staff_value, fileValue: rows[0].file_value } : null;
}

/**
 * Record a staff change. A live change for the same field is updated in place
 * and keeps the file value it has; otherwise a new one is added with `fileValue`
 * (SQL null when the file gave none).
 */
export async function saveOverride(
  tx: Tx,
  o: {
    target: { ownerId: number } | { receivableId: number };
    field: string;
    staffValue: unknown;
    fileValue: unknown;
    existing: CurrentOverride | null;
    at: Date;
  },
): Promise<void> {
  const staff = JSON.stringify(o.staffValue ?? null);
  if (o.existing) {
    await tx.query("update field_override set staff_value = $2::jsonb, updated_at = $3 where id = $1", [o.existing.id, staff, o.at]);
    return;
  }
  const file = o.fileValue === null || o.fileValue === undefined ? null : JSON.stringify(o.fileValue);
  await tx.query(
    `insert into field_override (owner_id, receivable_id, field, staff_value, file_value, set_at, updated_at)
     values ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $6)`,
    ["ownerId" in o.target ? o.target.ownerId : null, "receivableId" in o.target ? o.target.receivableId : null, o.field, staff, file, o.at],
  );
}

/** Running enrollments of the Owner stop where they are, with a reason. Returns the ones that were held. */
export async function holdRunningEnrollments(tx: Tx, ownerId: number, code: string, detail: string, at: Date): Promise<number[]> {
  const { rows } = await tx.query<{ id: string }>(
    `update automation_enrollment
        set status = 'held', hold_code = $2, hold_detail = $3, held_since = $4, defer_code = null, next_run_at = null
      where owner_id = $1 and status = 'running' returning id::text`,
    [ownerId, code, detail, at],
  );
  return rows.map((r) => int(r.id));
}

export async function countHeldEnrollments(tx: Tx, ownerId: number): Promise<number> {
  const { rows } = await tx.query<{ n: string }>(
    "select count(*)::text as n from automation_enrollment where owner_id = $1 and status = 'held'",
    [ownerId],
  );
  return int(rows[0].n);
}

export type OwnerSignals = {
  lastReplyAt: Date | null;
  /** Clients where the Owner has an active commitment. */
  activeCommitmentClientIds: number[];
  brokenCommitmentClientIds: number[];
  /** An enrollment is open: running, held or failed. */
  inAutomation: boolean;
  heldEnrollment: boolean;
  /** Why the held enrollments are held, in words for staff. */
  heldDetails: string[];
};

/** Last reply, commitments and enrollments for each Owner, keyed by Owner id. Owners with none have no entry. */
export async function listOwnerSignals(): Promise<Map<number, OwnerSignals>> {
  const signals = new Map<number, OwnerSignals>();
  const of = (id: number): OwnerSignals => {
    let s = signals.get(id);
    if (!s) {
      s = { lastReplyAt: null, activeCommitmentClientIds: [], brokenCommitmentClientIds: [], inAutomation: false, heldEnrollment: false, heldDetails: [] };
      signals.set(id, s);
    }
    return s;
  };
  const replies = await pool.query<{ owner_id: string; last: Date }>(
    "select owner_id::text, max(received_at) as last from message where direction = 'inbound' and received_at is not null group by owner_id",
  );
  for (const r of replies.rows) of(int(r.owner_id)).lastReplyAt = r.last;
  const commitments = await pool.query<{ owner_id: string; client_id: string; status: string }>(
    "select owner_id::text, client_id::text, status from commitment where status in ('active', 'broken')",
  );
  for (const r of commitments.rows) {
    const s = of(int(r.owner_id));
    (r.status === "active" ? s.activeCommitmentClientIds : s.brokenCommitmentClientIds).push(int(r.client_id));
  }
  const enrollments = await pool.query<{ owner_id: string; status: string; hold_detail: string | null }>(
    "select owner_id::text, status, hold_detail from automation_enrollment where status in ('running', 'held', 'failed')",
  );
  for (const r of enrollments.rows) {
    const s = of(int(r.owner_id));
    s.inAutomation = true;
    if (r.status === "held") {
      s.heldEnrollment = true;
      if (r.hold_detail !== null && !s.heldDetails.includes(r.hold_detail)) s.heldDetails.push(r.hold_detail);
    }
  }
  return signals;
}
