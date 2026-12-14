import { insertTimelineEvent, listTimelineForOwnerChain, type TimelineRefs } from "@/db/timeline";
import type { Tx } from "@/db/tx";
import { describe, type TimelineItem, type TimelineType } from "@/domain/timeline";

/** Append one event. Call inside the caller's transaction, with the operation's single `t`. */
export async function appendTimeline(input: {
  tx: Tx;
  ownerId: number;
  type: TimelineType;
  at: Date;
  refs?: TimelineRefs;
  /** One line for staff; defaults to the standard wording for the type. */
  summary?: string;
  payload?: Record<string, unknown>;
}): Promise<void> {
  await insertTimelineEvent(input.tx, {
    ownerId: input.ownerId,
    type: input.type,
    at: input.at,
    summary: input.summary ?? "",
    refs: input.refs ?? {},
    payload: input.payload ?? {},
  });
}

export type TimelineEntry = TimelineItem & { text: string };

/** The owner's timeline, including events of owners merged into it, newest first. */
export async function listTimelineForOwner(input: { ownerId: number }): Promise<TimelineEntry[]> {
  const items = await listTimelineForOwnerChain(input.ownerId);
  return items.map((item) => ({ ...item, text: describe(item) }));
}
