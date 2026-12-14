// SQL for automations: the draft canvas, going live, stopping, and the
// enrollments listed on an automation's page.
import { expectOneRow, type Tx } from "@/db/tx";
import type { Canvas, CanvasValidation, Graph } from "@/domain/canvas";
import type { AutomationStatus } from "@/domain/canvas";
import { pool } from "@/lib/db";

const int = (text: string): number => Number.parseInt(text, 10);

export type AutomationRecord = {
  id: number;
  name: string;
  status: AutomationStatus;
  canvas: Canvas;
  validation: CanvasValidation | null;
  graph: Graph | null;
  copiedFromId: number | null;
  createdAt: Date;
  updatedAt: Date;
  liveAt: Date | null;
  stoppedAt: Date | null;
};

type Row = {
  id: string; name: string; status: AutomationStatus; canvas: Canvas; validation: CanvasValidation | null;
  graph: Graph | null; copied_from_id: string | null; created_at: Date; updated_at: Date;
  live_at: Date | null; stopped_at: Date | null;
};

const toRecord = (r: Row): AutomationRecord => ({
  id: int(r.id), name: r.name, status: r.status, canvas: r.canvas, validation: r.validation, graph: r.graph,
  copiedFromId: r.copied_from_id === null ? null : int(r.copied_from_id), createdAt: r.created_at,
  updatedAt: r.updated_at, liveAt: r.live_at, stoppedAt: r.stopped_at,
});

export async function insertAutomation(
  tx: Tx,
  a: { name: string; canvas: Canvas; validation: CanvasValidation | null; copiedFromId?: number; at: Date },
): Promise<number> {
  const { rows } = await tx.query<{ id: string }>(
    `insert into automation (name, canvas, validation, validated_at, copied_from_id, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $6) returning id::text`,
    [a.name, JSON.stringify(a.canvas), a.validation === null ? null : JSON.stringify(a.validation),
      a.validation === null ? null : a.at, a.copiedFromId ?? null, a.at],
  );
  return int(rows[0].id);
}

export async function getAutomationRecord(id: number): Promise<AutomationRecord | null> {
  const { rows } = await pool.query<Row>("select id::text, name, status, canvas, validation, graph, copied_from_id::text, created_at, updated_at, live_at, stopped_at from automation where id = $1", [id]);
  return rows[0] ? toRecord(rows[0]) : null;
}

export async function lockAutomationRecord(tx: Tx, id: number): Promise<AutomationRecord | null> {
  const { rows } = await tx.query<Row>("select id::text, name, status, canvas, validation, graph, copied_from_id::text, created_at, updated_at, live_at, stopped_at from automation where id = $1 for update", [id]);
  return rows[0] ? toRecord(rows[0]) : null;
}

/** Only a draft changes; returns false when the automation is no longer a draft. */
export async function updateDraft(
  tx: Tx,
  id: number,
  f: { name: string; canvas: Canvas; validation: CanvasValidation; at: Date },
): Promise<boolean> {
  const { rowCount } = await tx.query(
    `update automation set name = $2, canvas = $3, validation = $4, validated_at = $5, updated_at = $5
      where id = $1 and status = 'draft'`,
    [id, f.name, JSON.stringify(f.canvas), JSON.stringify(f.validation), f.at],
  );
  return rowCount === 1;
}

/** draft -> live, writing the graph the automation runs from. */
export async function activate(tx: Tx, id: number, f: { canvas: Canvas; validation: CanvasValidation; graph: Graph; at: Date }): Promise<void> {
  const { rowCount } = await tx.query(
    `update automation set status = 'live', canvas = $2, validation = $3, validated_at = $5, graph = $4, live_at = $5, updated_at = $5
      where id = $1 and status = 'draft'`,
    [id, JSON.stringify(f.canvas), JSON.stringify(f.validation), JSON.stringify(f.graph), f.at],
  );
  expectOneRow(rowCount, "activate automation");
}

/** live -> stopped. */
export async function stop(tx: Tx, id: number, at: Date): Promise<void> {
  const { rowCount } = await tx.query(
    `update automation set status = 'stopped', stopped_at = $2, updated_at = $2 where id = $1 and status = 'live'`,
    [id, at],
  );
  expectOneRow(rowCount, "stop automation");
}

/** Enrollments still open on a stopped automation end here. Returns their owners, for the timeline. */
export async function cancelOpenEnrollments(tx: Tx, automationId: number, at: Date): Promise<Array<{ id: number; ownerId: number }>> {
  const { rows } = await tx.query<{ id: string; owner_id: string }>(
    `update automation_enrollment
        set status = 'cancelled', ended_at = $2, end_reason = 'automation_stopped',
            next_run_at = null, defer_code = null, hold_code = null, hold_detail = null, held_since = null,
            failure_reason = null, failed_at = null
      where automation_id = $1 and status in ('running', 'held', 'failed')
      returning id::text, owner_id::text`,
    [automationId, at],
  );
  return rows.map((r) => ({ id: int(r.id), ownerId: int(r.owner_id) }));
}

export type AutomationSummary = {
  id: number; name: string; status: AutomationStatus; updatedAt: Date;
  counts: { running: number; held: number; failed: number; completed: number };
};

export async function listAutomationSummaries(): Promise<AutomationSummary[]> {
  const { rows } = await pool.query<{
    id: string; name: string; status: AutomationStatus; updated_at: Date;
    running: string; held: string; failed: string; completed: string;
  }>(
    `select a.id::text, a.name, a.status, a.updated_at,
            count(*) filter (where e.status = 'running')::text as running,
            count(*) filter (where e.status = 'held')::text as held,
            count(*) filter (where e.status = 'failed')::text as failed,
            count(*) filter (where e.status = 'completed')::text as completed
       from automation a left join automation_enrollment e on e.automation_id = a.id
      group by a.id order by a.updated_at desc, a.id desc`,
  );
  return rows.map((r) => ({
    id: int(r.id), name: r.name, status: r.status, updatedAt: r.updated_at,
    counts: { running: int(r.running), held: int(r.held), failed: int(r.failed), completed: int(r.completed) },
  }));
}

export type EnrollmentRow = {
  id: number; ownerId: number; ownerName: string; clientName: string; status: string; currentStepId: string;
  holdCode: string | null; holdDetail: string | null; deferCode: string | null; failureReason: string | null; nextRunAt: Date | null; startedAt: Date;
};

export async function listEnrollmentsOfAutomation(automationId: number): Promise<EnrollmentRow[]> {
  const { rows } = await pool.query<{
    id: string; owner_id: string; owner_name: string; client_name: string; status: string; current_step_id: string;
    hold_code: string | null; hold_detail: string | null; defer_code: string | null; failure_reason: string | null; next_run_at: Date | null; started_at: Date;
  }>(
    `select e.id::text, e.owner_id::text, o.display_name as owner_name, c.name as client_name, e.status, e.current_step_id,
            e.hold_code, e.hold_detail, e.defer_code, e.failure_reason, e.next_run_at, e.started_at
       from automation_enrollment e join owner o on o.id = e.owner_id join client c on c.id = e.client_id
      where e.automation_id = $1 order by e.started_at desc, e.id desc`,
    [automationId],
  );
  return rows.map((r) => ({
    id: int(r.id), ownerId: int(r.owner_id), ownerName: r.owner_name, clientName: r.client_name, status: r.status,
    currentStepId: r.current_step_id, holdCode: r.hold_code, holdDetail: r.hold_detail, deferCode: r.defer_code,
    failureReason: r.failure_reason, nextRunAt: r.next_run_at, startedAt: r.started_at,
  }));
}

// ---------------------------------------------------------------- enrollments

export type EnrollmentStatus = "running" | "held" | "failed" | "completed" | "cancelled";

/** One enrollment with every column that carries its state. */
export type EnrollmentRecord = {
  id: number;
  automationId: number;
  ownerId: number;
  clientId: number;
  status: EnrollmentStatus;
  currentStepId: string;
  currentStepType: string;
  enteredStepAt: Date;
  nextRunAt: Date | null;
  waitUntil: Date | null;
  holdCode: string | null;
  holdDetail: string | null;
  heldSince: Date | null;
  deferCode: string | null;
  failureReason: string | null;
  failedAt: Date | null;
  startedAt: Date;
  endedAt: Date | null;
  endReason: string | null;
  joinGroupId: string | null;
};

type EnrollmentDbRow = {
  id: string; automation_id: string; owner_id: string; client_id: string; status: EnrollmentStatus; current_step_id: string;
  current_step_type: string; entered_step_at: Date; next_run_at: Date | null; wait_until: Date | null; hold_code: string | null;
  hold_detail: string | null; held_since: Date | null; defer_code: string | null; failure_reason: string | null;
  failed_at: Date | null; started_at: Date; ended_at: Date | null; end_reason: string | null; join_group_id: string | null;
};

const toEnrollment = (r: EnrollmentDbRow): EnrollmentRecord => ({
  id: int(r.id), automationId: int(r.automation_id), ownerId: int(r.owner_id), clientId: int(r.client_id), status: r.status,
  currentStepId: r.current_step_id, currentStepType: r.current_step_type, enteredStepAt: r.entered_step_at,
  nextRunAt: r.next_run_at, waitUntil: r.wait_until, holdCode: r.hold_code, holdDetail: r.hold_detail, heldSince: r.held_since,
  deferCode: r.defer_code, failureReason: r.failure_reason, failedAt: r.failed_at, startedAt: r.started_at,
  endedAt: r.ended_at, endReason: r.end_reason, joinGroupId: r.join_group_id,
});

/** Everything an enrollment's state is made of; `saveEnrollment` writes all of it so no stale column survives a move. */
export type EnrollmentState = Pick<
  EnrollmentRecord,
  | "status" | "currentStepId" | "currentStepType" | "enteredStepAt" | "nextRunAt" | "waitUntil" | "holdCode" | "holdDetail"
  | "heldSince" | "deferCode" | "failureReason" | "failedAt" | "endedAt" | "endReason"
>;

export const stateOf = (e: EnrollmentRecord): EnrollmentState => ({
  status: e.status, currentStepId: e.currentStepId, currentStepType: e.currentStepType, enteredStepAt: e.enteredStepAt,
  nextRunAt: e.nextRunAt, waitUntil: e.waitUntil, holdCode: e.holdCode, holdDetail: e.holdDetail, heldSince: e.heldSince,
  deferCode: e.deferCode, failureReason: e.failureReason, failedAt: e.failedAt, endedAt: e.endedAt, endReason: e.endReason,
});

/** Reads an enrollment and locks it; with `skipLocked`, null also means "someone else holds it". */
export async function lockEnrollment(tx: Tx, id: number, skipLocked = false): Promise<EnrollmentRecord | null> {
  const { rows } = skipLocked
    ? await tx.query<EnrollmentDbRow>(
        `select id::text, automation_id::text, owner_id::text, client_id::text, status, current_step_id, current_step_type,
  entered_step_at, next_run_at, wait_until, hold_code, hold_detail, held_since, defer_code, failure_reason, failed_at,
  started_at, ended_at, end_reason, join_group_id::text from automation_enrollment where id = $1 for update skip locked`,
        [id],
      )
    : await tx.query<EnrollmentDbRow>(
        `select id::text, automation_id::text, owner_id::text, client_id::text, status, current_step_id, current_step_type,
  entered_step_at, next_run_at, wait_until, hold_code, hold_detail, held_since, defer_code, failure_reason, failed_at,
  started_at, ended_at, end_reason, join_group_id::text from automation_enrollment where id = $1 for update`,
        [id],
      );
  return rows[0] ? toEnrollment(rows[0]) : null;
}

export async function getEnrollment(id: number): Promise<EnrollmentRecord | null> {
  const { rows } = await pool.query<EnrollmentDbRow>(`select id::text, automation_id::text, owner_id::text, client_id::text, status, current_step_id, current_step_type,
  entered_step_at, next_run_at, wait_until, hold_code, hold_detail, held_since, defer_code, failure_reason, failed_at,
  started_at, ended_at, end_reason, join_group_id::text from automation_enrollment where id = $1`, [id]);
  return rows[0] ? toEnrollment(rows[0]) : null;
}

/** Writes the whole state of an enrollment that is still in `from`; a lost race throws ConflictError. */
export async function saveEnrollment(tx: Tx, id: number, from: EnrollmentStatus, s: EnrollmentState): Promise<void> {
  const { rowCount } = await tx.query(
    `update automation_enrollment
        set status = $3, current_step_id = $4, current_step_type = $5, entered_step_at = $6, next_run_at = $7, wait_until = $8,
            hold_code = $9, hold_detail = $10, held_since = $11, defer_code = $12, failure_reason = $13, failed_at = $14,
            ended_at = $15, end_reason = $16
      where id = $1 and status = $2`,
    [id, from, s.status, s.currentStepId, s.currentStepType, s.enteredStepAt, s.nextRunAt, s.waitUntil, s.holdCode,
      s.holdDetail, s.heldSince, s.deferCode, s.failureReason, s.failedAt, s.endedAt, s.endReason],
  );
  expectOneRow(rowCount, `enrollment ${id} ${from} -> ${s.status}`);
}

/** Adds the Owner to the automation. Null when the Owner already has an open enrollment for this Client. */
export async function insertEnrollment(
  tx: Tx,
  e: { automationId: number; ownerId: number; clientId: number; stepId: string; stepType: string; joinGroupId: string; at: Date },
): Promise<number | null> {
  const { rows } = await tx.query<{ id: string }>(
    `insert into automation_enrollment
       (automation_id, owner_id, client_id, current_step_id, current_step_type, entered_step_at, next_run_at, started_at, join_group_id)
     values ($1, $2, $3, $4, $5, $6, $6, $6, $7)
     on conflict (automation_id, owner_id, client_id) where status in ('running', 'held', 'failed') do nothing
     returning id::text`,
    [e.automationId, e.ownerId, e.clientId, e.stepId, e.stepType, e.at, e.joinGroupId],
  );
  return rows[0] ? int(rows[0].id) : null;
}

/** The Owner's enrollments that can still change (running or held), locked. */
export async function lockOpenEnrollmentsForOwner(tx: Tx, ownerId: number): Promise<EnrollmentRecord[]> {
  const { rows } = await tx.query<EnrollmentDbRow>(
    `select id::text, automation_id::text, owner_id::text, client_id::text, status, current_step_id, current_step_type,
  entered_step_at, next_run_at, wait_until, hold_code, hold_detail, held_since, defer_code, failure_reason, failed_at,
  started_at, ended_at, end_reason, join_group_id::text from automation_enrollment where owner_id = $1 and status in ('running', 'held') order by id for update`,
    [ownerId],
  );
  return rows.map(toEnrollment);
}

/** Owners with an enrollment that is running or held. */
export async function ownerIdsWithOpenEnrollments(): Promise<number[]> {
  const { rows } = await pool.query<{ owner_id: string }>(
    "select distinct owner_id::text from automation_enrollment where status in ('running', 'held') order by 1",
  );
  return rows.map((r) => int(r.owner_id));
}

/** Ids of running enrollments due at `t`, oldest first. Locked only for this short transaction. */
export async function claimDueEnrollments(tx: Tx, t: Date, limit: number): Promise<number[]> {
  const { rows } = await tx.query<{ id: string }>(
    `select id::text from automation_enrollment
      where status = 'running' and next_run_at <= $1
      order by next_run_at, id limit $2 for update skip locked`,
    [t, limit],
  );
  return rows.map((r) => int(r.id));
}

/** Staff-facing rows for one Owner's page. */
export type OwnerEnrollmentRow = {
  id: number; automationId: number; automationName: string; clientId: number; clientName: string; status: EnrollmentStatus;
  currentStepId: string; graph: Graph | null; holdCode: string | null; holdDetail: string | null; deferCode: string | null;
  failureReason: string | null; nextRunAt: Date | null; waitUntil: Date | null; startedAt: Date;
};

export async function listEnrollmentsOfOwner(ownerId: number): Promise<OwnerEnrollmentRow[]> {
  const { rows } = await pool.query<{
    id: string; automation_id: string; automation_name: string; client_id: string; client_name: string; status: EnrollmentStatus;
    current_step_id: string; graph: Graph | null; hold_code: string | null; hold_detail: string | null; defer_code: string | null;
    failure_reason: string | null; next_run_at: Date | null; wait_until: Date | null; started_at: Date;
  }>(
    `select e.id::text, e.automation_id::text, a.name as automation_name, e.client_id::text, c.name as client_name, e.status,
            e.current_step_id, a.graph, e.hold_code, e.hold_detail, e.defer_code, e.failure_reason, e.next_run_at, e.wait_until, e.started_at
       from automation_enrollment e join automation a on a.id = e.automation_id join client c on c.id = e.client_id
      where e.owner_id = $1 order by (e.status in ('running', 'held', 'failed')) desc, e.started_at desc, e.id desc`,
    [ownerId],
  );
  return rows.map((r) => ({
    id: int(r.id), automationId: int(r.automation_id), automationName: r.automation_name, clientId: int(r.client_id),
    clientName: r.client_name, status: r.status, currentStepId: r.current_step_id, graph: r.graph, holdCode: r.hold_code,
    holdDetail: r.hold_detail, deferCode: r.defer_code, failureReason: r.failure_reason, nextRunAt: r.next_run_at,
    waitUntil: r.wait_until, startedAt: r.started_at,
  }));
}

/** Has the Owner written in (including replies staff attached) since `since`? */
export async function hasInboundSince(ownerId: number, since: Date): Promise<boolean> {
  const { rows } = await pool.query(
    "select 1 from message where owner_id = $1 and direction = 'inbound' and (received_at >= $2 or created_at >= $2) limit 1",
    [ownerId, since],
  );
  return rows.length > 0;
}

export async function hasActiveCommitment(ownerId: number, clientId: number): Promise<boolean> {
  const { rows } = await pool.query(
    "select 1 from commitment where owner_id = $1 and client_id = $2 and status = 'active' limit 1",
    [ownerId, clientId],
  );
  return rows.length > 0;
}

/** The automation message already made for this step of this enrollment (not a cancelled one). */
export async function findStepMessage(
  enrollmentId: number,
  stepId: string,
): Promise<{ id: number; status: "sending" | "sent" | "failed"; nextRetryAt: Date | null } | null> {
  const { rows } = await pool.query<{ id: string; status: "sending" | "sent" | "failed"; next_retry_at: Date | null }>(
    "select id::text, status, next_retry_at from message where enrollment_id = $1 and step_id = $2 and status <> 'cancelled'",
    [enrollmentId, stepId],
  );
  return rows[0] ? { id: int(rows[0].id), status: rows[0].status, nextRetryAt: rows[0].next_retry_at } : null;
}

/** Owners who already have an open (running, held or failed) enrollment in this automation for this Client. */
export async function openEnrollmentOwnerIds(automationId: number, clientId: number): Promise<Set<number>> {
  const { rows } = await pool.query<{ owner_id: string }>(
    "select owner_id::text from automation_enrollment where automation_id = $1 and client_id = $2 and status in ('running', 'held', 'failed')",
    [automationId, clientId],
  );
  return new Set(rows.map((r) => int(r.owner_id)));
}
