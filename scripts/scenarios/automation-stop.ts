// Automation lifecycle: a draft saves even when wrong; an invalid canvas cannot
// go live; going live writes the graph and locks the canvas; stopping is final
// and takes owners out; a copy is a fresh draft that remembers its source.

import { check, resetDb, testPool } from "./_lib/db";
import type { Canvas } from "@/domain/canvas";

const good: Canvas = {
  nodes: [
    { id: "s", type: "start", position: { x: 0, y: 0 } },
    { id: "m", type: "send", position: { x: 1, y: 0 }, data: { subject: "Hello {{owner_first_name}}", body: "You owe {{balance}}." } },
    { id: "w", type: "wait", position: { x: 2, y: 0 }, data: { minutes: 60 } },
    { id: "b", type: "branch", position: { x: 3, y: 0 }, data: { question: "replied" } },
    { id: "e", type: "end", position: { x: 4, y: 0 } },
  ],
  edges: [
    { source: "s", target: "m" },
    { source: "m", target: "w" },
    { source: "w", target: "b" },
    { source: "b", target: "e", sourceHandle: "yes" },
    { source: "b", target: "e", sourceHandle: "no" },
  ],
};

async function main() {
  await resetDb();
  const svc = await import("@/services/automation");

  const created = await svc.createDraft({ name: "  Chase  " });
  check(created.ok, "draft is created");
  const id = created.value.automationId;
  const fresh = await svc.getAutomation({ automationId: id });
  check(fresh.ok && fresh.value.automation.name === "Chase" && fresh.value.automation.status === "draft", "new draft is named and a draft");
  check(fresh.value.automation.graph === null, "a draft has no graph");

  // A draft saves with problems, and they are listed.
  const broken = await svc.saveDraft({ automationId: id, name: "Chase", canvas: { ...good, edges: good.edges.slice(0, 3) } });
  check(broken.ok && !broken.value.validation.ok, "a wrong canvas saves, with problems reported");
  check(broken.value.validation.errors.some((e) => e.code === "missing_exit"), "the Branch exits are reported");

  // It cannot go live while invalid, and stays a draft.
  const early = await svc.activateAutomation({ automationId: id });
  check(!early.ok && early.code === "validation_failed", "an invalid canvas cannot be turned on");
  const stillDraft = await svc.getAutomation({ automationId: id });
  check(stillDraft.ok && stillDraft.value.automation.status === "draft", "still a draft after the refusal");

  // The database refuses it too, even around the service.
  let refused = false;
  try {
    await testPool.query("update automation set status = 'live', live_at = now(), graph = '{}' where id = $1", [id]);
  } catch (error) {
    refused = (error as { constraint?: string }).constraint === "automation_validated_ck";
  }
  check(refused, "automation_validated_ck blocks going live without a passing check");

  const saved = await svc.saveDraft({ automationId: id, name: "Chase", canvas: good });
  check(saved.ok && saved.value.validation.ok, "a good canvas saves clean");
  check(svc.parseCanvas('{"nodes": 3}') === null && svc.parseCanvas("not json") === null, "malformed canvas JSON is not accepted");

  const live = await svc.activateAutomation({ automationId: id });
  check(live.ok, `turned on: ${JSON.stringify(live)}`);
  const after = await svc.getAutomation({ automationId: id });
  check(after.ok, "live automation loads");
  const a = after.value.automation;
  check(a.status === "live" && a.graph !== null && a.liveAt !== null, "live automation has a graph");
  check(Object.keys(a.graph.steps).length === 5 && a.graph.edges.b.yes === "e" && a.graph.edges.b.no === "e", "the graph has every step and both Branch exits");

  const edit = await svc.saveDraft({ automationId: id, name: "Other", canvas: good });
  check(!edit.ok && edit.code === "not_draft", "saving a live automation returns not_draft");
  const again = await svc.activateAutomation({ automationId: id });
  check(!again.ok && again.code === "not_draft", "cannot be turned on twice");

  // An owner in the automation, so stopping has someone to take out.
  const owner = await testPool.query<{ id: string }>(
    `insert into owner (display_name, name_key, email_status, phone_status, created_at, updated_at)
     values ('Test Owner', 'test owner', 'missing', 'missing', now(), now()) returning id::text`,
  );
  const client = await testPool.query<{ id: string }>("insert into client (name, name_key, created_at) values ('C', 'c', now()) returning id::text");
  await testPool.query(
    `insert into automation_enrollment (automation_id, owner_id, client_id, current_step_id, current_step_type, entered_step_at, next_run_at, started_at)
     values ($1, $2, $3, 'm', 'send', now(), now(), now())`,
    [id, owner.rows[0].id, client.rows[0].id],
  );

  // Enrollments in every other state: held, failed (both still open) and completed (already over).
  const extra = async (name: string, columns: string, values: string): Promise<string> => {
    const o = await testPool.query<{ id: string }>(
      `insert into owner (display_name, name_key, email_status, phone_status, created_at, updated_at)
       values ($1, lower($1), 'missing', 'missing', now(), now()) returning id::text`, [name]);
    await testPool.query(
      `insert into automation_enrollment (automation_id, owner_id, client_id, current_step_id, current_step_type, entered_step_at, started_at, ${columns})
       values ($1, $2, $3, $4, $5, now(), now(), ${values})`,
      [id, o.rows[0].id, client.rows[0].id, ...(columns.includes("ended_at") ? ["e", "end"] : ["m", "send"])],
    );
    return o.rows[0].id;
  };
  const heldOwner = await extra("Held Owner", "status, hold_code, held_since", "'held', 'dnc', now()");
  const failedOwner = await extra("Failed Owner", "status, failure_reason, failed_at", "'failed', 'refused', now()");
  const doneOwner = await extra("Done Owner", "status, ended_at, end_reason", "'completed', now(), 'completed'");

  const stopped = await svc.stopAutomation({ automationId: id });
  check(stopped.ok && stopped.value.cancelledEnrollments === 3, `stop cancels every open enrollment (running, held, failed): ${JSON.stringify(stopped)}`);
  const states = await testPool.query<{ owner_id: string; status: string }>("select owner_id::text, status from automation_enrollment where automation_id = $1", [id]);
  check(states.rows.filter((r) => r.status === "cancelled").length === 3 && states.rows.length === 4, "the three open ones are cancelled");
  check(states.rows.find((r) => r.owner_id === doneOwner)?.status === "completed", "a completed enrollment stays completed");
  for (const o of [heldOwner, failedOwner]) {
    check(states.rows.find((r) => r.owner_id === o)?.status === "cancelled", "held and failed enrollments are cancelled too");
  }
  check(
    (await testPool.query("select 1 from timeline_event where owner_id = $1 and type = 'enrollment.cancelled'", [doneOwner])).rowCount === 0,
    "nothing is written for the one that had already finished",
  );
  const e = await testPool.query("select status, end_reason from automation_enrollment where automation_id = $1 and owner_id = $2", [id, owner.rows[0].id]);
  check(e.rows[0].status === "cancelled" && e.rows[0].end_reason === "automation_stopped", "enrollment cancelled with its reason");
  const ev = await testPool.query("select 1 from timeline_event where owner_id = $1 and type = 'enrollment.cancelled'", [owner.rows[0].id]);
  check(ev.rows.length === 1, "the cancellation is on the owner's timeline");
  const restart = await svc.activateAutomation({ automationId: id });
  check(!restart.ok && restart.code === "not_draft", "a stopped automation cannot be turned on again");
  const stopAgain = await svc.stopAutomation({ automationId: id });
  check(!stopAgain.ok && stopAgain.code === "not_live", "stopping twice is refused");
  const stoppedRow = await svc.getAutomation({ automationId: id });
  check(stoppedRow.ok && stoppedRow.value.automation.status === "stopped" && stoppedRow.value.automation.stoppedAt !== null && stoppedRow.value.automation.graph !== null, "stopped keeps its graph");

  // Copy as draft.
  const copy = await svc.copyAsDraft({ automationId: id, name: "Chase v2" });
  check(copy.ok, "copy is created");
  const copied = await svc.getAutomation({ automationId: copy.value.automationId });
  check(copied.ok, "copy loads");
  const c = copied.value.automation;
  check(c.status === "draft" && c.graph === null && c.copiedFromId === id, "the copy is a draft that points at its source");
  check(c.canvas.nodes.map((n) => n.id).join() === "s,m,w,b,e" && c.canvas.edges.length === 5, "the copy has the same canvas");
  const editable = await svc.saveDraft({ automationId: c.id, name: "Chase v2", canvas: good });
  check(editable.ok, "the copy can be edited");

  console.log("automation-stop: ok");
  await testPool.end();
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
