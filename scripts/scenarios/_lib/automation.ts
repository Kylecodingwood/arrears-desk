// Shared setup for the automation scenarios: a scripted email provider, live automations built from a canvas, and
// small readers for enrollments and messages.
import { check, testPool } from "./db";
import { EmailProviderError, type SendEmailRequest } from "@/lib/email";
import type { Canvas } from "@/domain/canvas";
import { harbourClientId, one } from "./messaging";

/** Start, two Sends, an hour's Wait, a Branch on replies, End. */
export const chaseCanvas: Canvas = {
  nodes: [
    { id: "s", type: "start", position: { x: 0, y: 0 } },
    { id: "m1", type: "send", position: { x: 1, y: 0 }, data: { subject: "First {{owner_first_name}}", body: "You owe {{balance}}." } },
    { id: "m2", type: "send", position: { x: 2, y: 0 }, data: { subject: "Second {{owner_first_name}}", body: "Still {{balance}}." } },
    { id: "w", type: "wait", position: { x: 3, y: 0 }, data: { minutes: 60 } },
    { id: "b", type: "branch", position: { x: 4, y: 0 }, data: { question: "replied" } },
    { id: "e", type: "end", position: { x: 5, y: 0 } },
  ],
  edges: [
    { source: "s", target: "m1" },
    { source: "m1", target: "m2" },
    { source: "m2", target: "w" },
    { source: "w", target: "b" },
    { source: "b", target: "e", sourceHandle: "yes" },
    { source: "b", target: "e", sourceHandle: "no" },
  ],
};

export type EnrollmentRow = {
  status: string; current_step_id: string; next_run_at: Date | null; defer_code: string | null; hold_code: string | null;
  failure_reason: string | null; join_group_id: string | null; end_reason: string | null;
};

export type Step = "ok" | "retryable" | "permanent";

export async function world(canvas: Canvas = chaseCanvas) {
  const svc = await import("@/services/automation");
  const msg = await import("@/services/messaging");
  const clientId = await harbourClientId();

  const calls: SendEmailRequest[] = [];
  let script: Step[] = [];
  msg.useSenderForTests(async (request) => {
    calls.push(request);
    const step = script.shift() ?? "ok";
    if (step === "retryable") throw new EmailProviderError("provider timed out", true);
    if (step === "permanent") throw new EmailProviderError("recipient refused", false);
    return { providerId: `fake_${calls.length}`, mode: "local", intendedTo: request.to, deliveredTo: request.to, sentAt: "2026-11-23T10:00:00.000Z" };
  });

  async function liveAutomation(name = "Chase", withCanvas: Canvas = canvas): Promise<number> {
    const created = await svc.createDraft({ name });
    check(created.ok, "draft");
    const automationId = created.value.automationId;
    check((await svc.saveDraft({ automationId, name, canvas: withCanvas })).ok, "canvas saved");
    const live = await svc.activateAutomation({ automationId });
    check(live.ok, `live: ${JSON.stringify(live)}`);
    return automationId;
  }

  const enrollment = (id: number) =>
    one<EnrollmentRow>(
      `select status, current_step_id, next_run_at, defer_code, hold_code, failure_reason, join_group_id, end_reason
         from automation_enrollment where id = $1`, [id]);
  const enrollmentOf = async (automationId: number, owner: number): Promise<number> =>
    Number.parseInt((await one<{ id: string }>(
      "select id::text from automation_enrollment where automation_id = $1 and owner_id = $2 order by id desc limit 1", [automationId, owner])).id, 10);
  const enroll = async (automationId: number, owner: number, cid = clientId): Promise<number> => {
    const r = await svc.enrollOwners({ automationId, clientId: cid, ownerIds: [owner], includeCoOwners: false });
    check(r.ok && r.value.enrolled.length === 1, `enrolled: ${JSON.stringify(r)}`);
    return enrollmentOf(automationId, owner);
  };
  const run = async (id: number, t: Date) => {
    const r = await svc.processEnrollment({ enrollmentId: id, t });
    check(r.ok, `processed: ${JSON.stringify(r)}`);
    return r.value;
  };
  const autoMessages = async (owner: number, statuses?: string[]): Promise<number> =>
    Number.parseInt((await one<{ n: string }>(
      "select count(*)::text as n from message where owner_id = $1 and source = 'automation' and ($2::text[] is null or status = any($2))",
      [owner, statuses ?? null])).n, 10);
  /** Every sending or sent automated email holds exactly one daily slot, and every slot belongs to one of them. */
  const checkSlots = async (when: string): Promise<void> => {
    const live = Number.parseInt((await one<{ n: string }>(
      "select count(*)::text as n from message where source = 'automation' and status in ('sending','sent')", [])).n, 10);
    const slots = Number.parseInt((await one<{ n: string }>("select count(*)::text as n from automation_daily_quota", [])).n, 10);
    check(live === slots, `${when}: ${live} sending/sent automated emails but ${slots} daily slots`);
  };

  return {
    svc, msg, clientId, calls, liveAutomation, enrollment, enrollmentOf, enroll, run, autoMessages, checkSlots,
    script: (steps: Step[]) => { script = steps; },
    finish: () => msg.useSenderForTests(null),
  };
}
export { testPool };
