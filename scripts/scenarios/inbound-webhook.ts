// Replies arriving by webhook: a bad signature stores nothing; the same event
// delivered twice (even at once) leaves one stored email, one message and one
// timeline entry; the reply shows in the owner's conversation at once and stops
// automated email; a mailbox shared by owners lands in Unmatched and can be
// attached only once; a delivery that finds the email stored but no message
// adds the message.

import { Webhook } from "svix";

import { check, testPool } from "./_lib/db";
import { freezeClock, harbourClientId, importOriginal, newGroup, ownerId, resetClock } from "./_lib/messaging";
import type { Canvas } from "@/domain/canvas";
import type { ReceivedEmail } from "@/lib/email";

const SECRET = "whsec_bG9jYWwtc2ltdWxhdG9yLXNlY3JldC0xMjM0NTY=";
process.env.RESEND_WEBHOOK_SECRET = SECRET;

const canvas: Canvas = {
  nodes: [
    { id: "s", type: "start", position: { x: 0, y: 0 } },
    { id: "m", type: "send", position: { x: 1, y: 0 }, data: { subject: "Hello {{owner_first_name}}", body: "You owe {{balance}}." } },
    { id: "e", type: "end", position: { x: 2, y: 0 } },
  ],
  edges: [{ source: "s", target: "m" }, { source: "m", target: "e" }],
};

const inbox = new Map<string, ReceivedEmail>();
let counter = 0;

function incoming(from: string, to: string, text: string): ReceivedEmail {
  counter += 1;
  const id = `em_test_${counter}`;
  const email = { id, from, to: [to], subject: "Re: your account", text, html: null, messageId: `<${id}@test.local>`, headers: {}, receivedAt: "2026-11-23T10:00:00Z" };
  inbox.set(id, email);
  return email;
}

async function deliver(route: typeof import("@/app/api/webhooks/resend/route"), body: object, opts: { svixId?: string; secret?: string } = {}): Promise<Response> {
  const payload = JSON.stringify(body);
  const svixId = opts.svixId ?? `msg_${counter}_${Math.random().toString(36).slice(2)}`;
  const at = new Date();
  const signature = new Webhook(opts.secret ?? SECRET).sign(svixId, at, payload);
  return route.POST(new Request("http://localhost/api/webhooks/resend", {
    method: "POST",
    headers: { "content-type": "application/json", "svix-id": svixId, "svix-timestamp": String(Math.floor(at.getTime() / 1000)), "svix-signature": signature },
    body: payload,
  }));
}

const received = (emailId: string) => ({ type: "email.received", created_at: "2026-11-23T10:00:00Z", data: { email_id: emailId } });
const count = async (sql: string, params: unknown[] = []): Promise<number> => Number((await testPool.query(sql, params)).rows[0].n);

async function main() {
  await importOriginal();
  const svc = await import("@/services/messaging");
  const auto = await import("@/services/automation");
  const route = await import("@/app/api/webhooks/resend/route");
  svc.useReceiverForTests(async (id) => {
    const found = inbox.get(id);
    if (!found) throw new Error(`no test email ${id}`);
    return found;
  });
  await freezeClock("2026-11-23T10:00:00Z"); // Monday
  const clientId = await harbourClientId();
  const ciaran = await ownerId("Ciarán O'Brien");
  const fiona = await ownerId("Fiona Tierney");

  const sendTo = async (owner: number): Promise<{ id: number; replyTo: string }> => {
    const sent = await svc.sendManual({ ownerId: owner, clientId, recipientOwnerIds: [owner], subject: "Hello", body: "A note", sendGroupId: newGroup() });
    check(sent.ok && sent.value.messages[0].status === "sent", `sent to owner ${owner}: ${JSON.stringify(sent)}`);
    const row = await testPool.query("select id::text, reply_token from message where owner_id = $1 and direction = 'outbound'", [owner]);
    return { id: Number(row.rows[0].id), replyTo: `reply+${row.rows[0].reply_token}@reply.arrears-desk.test` };
  };
  const toCiaran = await sendTo(ciaran);
  const toFiona = await sendTo(fiona);

  // An automation with Ciarán running in it, so a reply has something to stop.
  const draft = await auto.createDraft({ name: "Chase" });
  check(draft.ok, "draft created");
  check((await auto.saveDraft({ automationId: draft.value.automationId, name: "Chase", canvas })).ok, "canvas saved");
  check((await auto.activateAutomation({ automationId: draft.value.automationId })).ok, "automation live");
  await testPool.query(
    `insert into automation_enrollment (automation_id, owner_id, client_id, current_step_id, current_step_type, entered_step_at, next_run_at, started_at)
     values ($1, $2, $3, 'm', 'send', now(), now() + interval '30 days', now())`,
    [draft.value.automationId, ciaran, clientId],
  );

  // ---- a wrong signature is refused and nothing is stored
  const reply = incoming("shared-box@example.com", toCiaran.replyTo, "I can pay on Friday");
  const forged = await deliver(route, received(reply.id), { secret: "whsec_" + Buffer.from("another-secret").toString("base64") });
  check(forged.status === 401, `bad signature gives 401, got ${forged.status}`);
  check((await count("select count(*) as n from inbound_email")) === 0 && (await count("select count(*) as n from message where direction = 'inbound'")) === 0, "nothing stored after a bad signature");
  const unsigned = await route.POST(new Request("http://localhost/api/webhooks/resend", { method: "POST", body: JSON.stringify(received(reply.id)) }));
  check(unsigned.status === 401, "a request with no signature gives 401");

  // ---- other events are ignored
  const other = await deliver(route, { type: "email.sent", data: { email_id: reply.id } });
  check(other.status === 204 && (await count("select count(*) as n from inbound_email")) === 0, "other event types give 204 and store nothing");

  // ---- the same event twice, the second time at the same moment as another copy
  const svixId = "msg_same_event";
  const first = await deliver(route, received(reply.id), { svixId });
  check(first.status === 200, `first delivery 200, got ${first.status}`);
  const convo = await svc.getConversation({ ownerId: ciaran });
  check(convo.ok && convo.value.some((g) => g.messages.some((m) => m.replies.length === 1 && m.replies[0].body === "I can pay on Friday")), "the reply is in the conversation right after the webhook, under the email it answers");
  const again = await Promise.all([deliver(route, received(reply.id), { svixId }), deliver(route, received(reply.id), { svixId })]);
  check(again.every((r) => r.status === 200), "repeat deliveries give 200");
  check((await count("select count(*) as n from inbound_email")) === 1, "one inbound_email");
  check((await count("select count(*) as n from message where inbound_email_id = $1", [reply.id])) === 1, "one inbound message");
  check((await count("select count(*) as n from timeline_event where owner_id = $1 and type = 'message.received'", [ciaran])) === 1, "one timeline entry");
  const msg = await testPool.query("select owner_id::text, source, in_reply_to_message_id::text as r from message where inbound_email_id = $1", [reply.id]);
  check(Number(msg.rows[0].owner_id) === ciaran && msg.rows[0].source === "reply" && Number(msg.rows[0].r) === toCiaran.id, "the reply belongs to Ciarán and answers his email");
  const stopped = await testPool.query("select stopped_by_reply_at from owner where id = $1", [ciaran]);
  check(stopped.rows[0].stopped_by_reply_at !== null, "automated email stopped for Ciarán");
  const enrol = await testPool.query("select status, hold_code from automation_enrollment where owner_id = $1", [ciaran]);
  check(enrol.rows[0].status === "held" && enrol.rows[0].hold_code === "stopped_by_reply", `his enrollment is held: ${JSON.stringify(enrol.rows[0])}`);
  check((await count("select count(*) as n from owner where stopped_by_reply_at is not null")) === 1, "nobody else was stopped");

  // ---- a mailbox shared by owners, and one nobody has: both go to Unmatched
  const niamh = Number((await testPool.query("select id::text from owner where id not in ($1, $2) order by id limit 1", [ciaran, fiona])).rows[0].id);
  await testPool.query("update owner set email = 'shared@example.com' where id in ($1, $2)", [fiona, niamh]);
  const shared = incoming("Shared <shared@example.com>", "info@reply.arrears-desk.test", "Please call me");
  const stranger = incoming("nobody@example.com", "info@reply.arrears-desk.test", "Who is this?");
  for (const e of [shared, stranger]) check((await deliver(route, received(e.id))).status === 200, "unmatched delivery gives 200");
  const reasons = await testPool.query("select provider_email_id, unmatched_reason from inbound_email where match_result = 'unmatched' order by provider_email_id");
  check(reasons.rows.length === 2, "two unmatched emails stored");
  check(reasons.rows.find((r) => r.provider_email_id === shared.id)?.unmatched_reason === "sender_shared_by_owners", "shared mailbox reason");
  check(reasons.rows.find((r) => r.provider_email_id === stranger.id)?.unmatched_reason === "no_token_and_unknown_sender", "unknown sender reason");
  check((await count("select count(*) as n from message where inbound_email_id = any($1)", [[shared.id, stranger.id]])) === 0, "unmatched emails belong to no owner");
  const listed = await svc.listUnmatched();
  check(listed.ok && listed.value.length === 2, "both listed for staff");

  // ---- two staff attach the same email to two owners at once: one wins
  const race = await Promise.all([
    svc.attachUnmatched({ providerEmailId: shared.id, ownerId: fiona }),
    svc.attachUnmatched({ providerEmailId: shared.id, ownerId: niamh }),
  ]);
  check(race.filter((r) => r.ok).length === 1, "only one attach succeeds");
  const lost = race.find((r) => !r.ok);
  check(lost && !lost.ok && lost.code === "already_attached", `the other is already_attached: ${JSON.stringify(lost)}`);
  const winner = race[0].ok ? fiona : niamh;
  check((await count("select count(*) as n from owner where id = $1 and stopped_by_reply_at is not null", [winner])) === 1, "the winner's automated email is stopped");
  check((await svc.listUnmatched()).ok, "list still loads");

  // ---- the email is stored but its message is not: the next delivery adds it, once
  const half = incoming("shared-box@example.com", toFiona.replyTo, "Half stored");
  await testPool.query(
    `insert into inbound_email (provider_email_id, svix_id, from_address, to_addresses, subject, text_body, received_at, match_result)
     values ($1, 'msg_half', 'shared-box@example.com', $2::jsonb, 'Re: your account', 'Half stored', '2026-11-23T10:00:00Z', 'matched')`,
    [half.id, JSON.stringify([toFiona.replyTo])],
  );
  check((await count("select count(*) as n from message where inbound_email_id = $1", [half.id])) === 0, "starting with no message");
  const healed = await Promise.all([deliver(route, received(half.id)), deliver(route, received(half.id))]);
  check(healed.every((r) => r.status === 200), "the delivery gives 200");
  const added = await testPool.query("select owner_id::text, in_reply_to_message_id::text as r from message where inbound_email_id = $1", [half.id]);
  check(added.rows.length === 1 && Number(added.rows[0].owner_id) === fiona && Number(added.rows[0].r) === toFiona.id, "the message was added, once, for Fiona");
  check((await count("select count(*) as n from inbound_email where provider_email_id = $1", [half.id])) === 1, "still one stored email");
  check((await count("select count(*) as n from timeline_event where type = 'message.received' and owner_id = $1", [fiona])) === 1, "one timeline entry for it");

  // ---- an email that cannot be fetched: Resend is told to try again
  const missing = await deliver(route, received("em_never_stored"));
  check(missing.status === 500, `a fetch failure gives 500, got ${missing.status}`);
  check((await count("select count(*) as n from inbound_email where provider_email_id = 'em_never_stored'")) === 0, "nothing stored for it");

  svc.useReceiverForTests(null);
  await resetClock();
  console.log("inbound-webhook: OK");
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
