// Timeline event types and the staff-facing wording for each (pure).

export const TIMELINE_TYPES = [
  "import.committed",
  "owner.contact_edited",
  "owner.disputed_set",
  "owner.disputed_cleared",
  "owner.dnc_set",
  "owner.dnc_cleared",
  "owner.paused",
  "owner.resumed",
  "owner.deceased_flagged",
  "owner.merged",
  "message.sent",
  "message.failed",
  "message.cancelled",
  "message.retried",
  "message.received",
  "message.attached",
  "commitment.recorded",
  "commitment.completed",
  "commitment.broken",
  "commitment.cancelled",
  "commitment.confirmation_skipped",
  "instalment.paid",
  "instalment.paid_undone",
  "instalment.missed",
  "enrollment.started",
  "enrollment.held",
  "enrollment.released",
  "enrollment.failed",
  "enrollment.completed",
  "enrollment.cancelled",
] as const;

export type TimelineType = (typeof TIMELINE_TYPES)[number];

export type TimelineItem = {
  id: number;
  ownerId: number;
  occurredAt: Date;
  type: TimelineType;
  /** The one-line summary stored when the event was written. */
  summary: string;
  detail: Record<string, unknown>;
  importBatchId: number | null;
  messageId: number | null;
  commitmentId: number | null;
  enrollmentId: number | null;
};

const WORDING: Record<TimelineType, string> = {
  "import.committed": "Import committed",
  "owner.contact_edited": "Contact details edited",
  "owner.disputed_set": "Receivable marked disputed",
  "owner.disputed_cleared": "Dispute cleared",
  "owner.dnc_set": "Marked do not contact",
  "owner.dnc_cleared": "Do not contact cleared",
  "owner.paused": "Automated email paused",
  "owner.resumed": "Automated email resumed",
  "owner.deceased_flagged": "Flagged as deceased",
  "owner.merged": "Merged with another owner",
  "message.sent": "Email sent",
  "message.failed": "Email failed",
  "message.cancelled": "Email cancelled",
  "message.retried": "Email retried",
  "message.received": "Reply received",
  "message.attached": "Unmatched reply attached",
  "commitment.recorded": "Commitment recorded",
  "commitment.completed": "Commitment completed",
  "commitment.broken": "Commitment broken",
  "commitment.cancelled": "Commitment cancelled",
  "commitment.confirmation_skipped": "Commitment confirmation not sent",
  "instalment.paid": "Instalment marked paid",
  "instalment.paid_undone": "Instalment paid mark undone",
  "instalment.missed": "Instalment missed",
  "enrollment.started": "Automation started",
  "enrollment.held": "Automation held",
  "enrollment.released": "Automation released",
  "enrollment.failed": "Automation failed",
  "enrollment.completed": "Automation completed",
  "enrollment.cancelled": "Automation cancelled",
};

/** The text staff see for an event: the label, then the stored summary when it adds something. */
export function describe(item: Pick<TimelineItem, "type" | "summary">): string {
  const label = WORDING[item.type];
  const summary = item.summary.trim();
  return summary === "" || summary === label ? label : `${label}: ${summary}`;
}

export function isTimelineType(value: string): value is TimelineType {
  return (TIMELINE_TYPES as readonly string[]).includes(value);
}
