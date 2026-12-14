import { pool } from "@/lib/db";
import { isTimelineType, type TimelineItem, type TimelineType } from "@/domain/timeline";
import type { Tx } from "@/db/tx";

export type TimelineRefs = {
  importBatchId?: number;
  messageId?: number;
  commitmentId?: number;
  enrollmentId?: number;
};

export async function insertTimelineEvent(
  tx: Tx,
  event: {
    ownerId: number;
    type: TimelineType;
    at: Date;
    summary: string;
    refs: TimelineRefs;
    payload: Record<string, unknown>;
  },
): Promise<void> {
  await tx.query(
    `insert into timeline_event
       (owner_id, occurred_at, type, summary, detail,
        import_batch_id, message_id, commitment_id, enrollment_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      event.ownerId,
      event.at,
      event.type,
      event.summary,
      JSON.stringify(event.payload),
      event.refs.importBatchId ?? null,
      event.refs.messageId ?? null,
      event.refs.commitmentId ?? null,
      event.refs.enrollmentId ?? null,
    ],
  );
}

type TimelineRow = {
  id: string;
  owner_id: string;
  occurred_at: Date;
  type: string;
  summary: string;
  detail: Record<string, unknown>;
  import_batch_id: string | null;
  message_id: string | null;
  commitment_id: string | null;
  enrollment_id: string | null;
};

const optionalId = (value: string | null): number | null => (value === null ? null : Number.parseInt(value, 10));

/**
 * Events of the owner and of every owner merged into it, directly or through a
 * chain of merges (events are never rewritten when owners merge). Newest first.
 */
export async function listTimelineForOwnerChain(ownerId: number): Promise<TimelineItem[]> {
  const { rows } = await pool.query<TimelineRow>(
    `with recursive chain as (
       select id from owner where id = $1
       union
       select o.id from owner o join chain c on o.merged_into_owner_id = c.id
     )
     select t.id, t.owner_id, t.occurred_at, t.type, t.summary, t.detail,
            t.import_batch_id, t.message_id, t.commitment_id, t.enrollment_id
       from timeline_event t
      where t.owner_id in (select id from chain)
      order by t.occurred_at desc, t.id desc`,
    [ownerId],
  );
  return rows.flatMap((row) =>
    isTimelineType(row.type)
      ? [
          {
            id: Number.parseInt(row.id, 10),
            ownerId: Number.parseInt(row.owner_id, 10),
            occurredAt: row.occurred_at,
            type: row.type,
            summary: row.summary,
            detail: row.detail,
            importBatchId: optionalId(row.import_batch_id),
            messageId: optionalId(row.message_id),
            commitmentId: optionalId(row.commitment_id),
            enrollmentId: optionalId(row.enrollment_id),
          },
        ]
      : [],
  );
}
