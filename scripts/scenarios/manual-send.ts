// Manual sending: one send group sends once however often it is submitted; a
// do-not-contact owner is refused; joint owners each get their own email in
// their own conversation; a Sunday-night manual email goes out at once and
// takes no automated-email slot.

import { replyTokens } from "@/domain/inbound";
import { check, testPool } from "./_lib/db";
import { freezeClock, harbourClientId, importOriginal, newGroup, one, outboxFiles, ownerId, resetClock } from "./_lib/messaging";

async function main() {
  await importOriginal();
  const svc = await import("@/services/messaging");
  const clientId = await harbourClientId();
  await freezeClock("2026-11-23T10:00:00Z"); // Monday

  // ---- Ciarán O'Brien (HA-B01): the template is filled in from his ledger
  const ciaran = await ownerId("Ciarán O'Brien");
  const preview = await svc.previewManualSend({ ownerId: ciaran, clientId, templateKey: "friendly-reminder" });
  check(preview.ok, `preview works: ${JSON.stringify(preview)}`);
  const text = `${preview.value.rendered.subject}\n${preview.value.rendered.body}`;
  check(text.includes("1,150.75"), "balance 1,150.75 (D-1042 counted once)");
  check(text.includes("HA-B01") && text.includes("Harbour View") && text.includes("1 October 2026"), "unit, development and oldest due date");
  check(!/\{\{/.test(text), "no placeholder left");
  check(preview.value.recipients.length === 1 && preview.value.recipients[0].email !== undefined, "one recipient with an address");

  const group = newGroup();
  const send = { ownerId: ciaran, clientId, recipientOwnerIds: [ciaran], templateKey: "friendly-reminder", subject: preview.value.raw.subject, body: preview.value.raw.body, sendGroupId: group };
  const first = await svc.sendManual(send);
  check(first.ok && first.value.messages.length === 1 && first.value.messages[0].status === "sent", `sent: ${JSON.stringify(first)}`);
  const key = `manual:${group}:${ciaran}`;
  check(outboxFiles(key).length === 1, "one file in the outbox");
  const second = await svc.sendManual(send);
  check(second.ok && second.value.messages[0].messageId === first.value.messages[0].messageId, "the second submit returns the first message");
  check(outboxFiles(key).length === 1, "still one file after submitting twice");
  check((await one<{ n: string }>("select count(*) as n from message where owner_id = $1", [ciaran])).n === "1", "one message row");

  // the reply address in the file carries the message's token, as the receiving side reads it
  const sentRow = await one<{ reply_token: string; template_key: string; source: string }>("select reply_token, template_key, source from message where owner_id = $1", [ciaran]);
  const files = outboxFiles(key);
  check(files[0].replyTo !== null && replyTokens([files[0].replyTo]).join() === sentRow.reply_token, "reply address matches the stored token");
  check(sentRow.source === "template" && sentRow.template_key === "friendly-reminder", "recorded as a template email");
  const convo = await svc.getConversation({ ownerId: ciaran });
  check(convo.ok && convo.value.length === 1 && convo.value[0].messages[0].status === "sent", "the conversation shows the sent email");

  // ---- Eoin Fitzgerald is do-not-contact: refused, nothing sent
  const eoin = await ownerId("Eoin Fitzgerald");
  const dncGroup = newGroup();
  const refused = await svc.sendManual({ ownerId: eoin, clientId, recipientOwnerIds: [], subject: "Hello", body: "A note", sendGroupId: dncGroup });
  check(!refused.ok && refused.code === "owner_dnc", `DNC refused: ${JSON.stringify(refused)}`);
  check(outboxFiles(`manual:${dncGroup}:${eoin}`).length === 0, "no file for the DNC owner");
  check((await one<{ n: string }>("select count(*) as n from message where owner_id = $1", [eoin])).n === "0", "no message row for the DNC owner");

  // ---- Niamh Kelly and Emer O'Brien share HA-A04; Emer has no address yet
  const niamh = await ownerId("Niamh Kelly");
  const emer = await ownerId("Emer O'Brien");
  const before = await svc.previewManualSend({ ownerId: niamh, clientId, templateKey: "friendly-reminder" });
  check(before.ok, "preview for Niamh");
  const emerRow = before.value.recipients.find((r) => r.ownerId === emer);
  check(emerRow?.blockedReason === "no_usable_email" && emerRow.email === undefined, "Emer cannot be ticked: no address");
  const tooEarly = await svc.sendManual({ ownerId: niamh, clientId, recipientOwnerIds: [niamh, emer], templateKey: "friendly-reminder", subject: before.value.raw.subject, body: before.value.raw.body, sendGroupId: newGroup() });
  check(!tooEarly.ok && tooEarly.code === "owner_no_usable_email", "sending to both is refused while Emer has no address");
  check((await one<{ n: string }>("select count(*) as n from message where owner_id = $1", [niamh])).n === "0", "and Niamh got nothing either");

  await testPool.query("update owner set email = 'emer.obrien@example.com', email_raw = 'emer.obrien@example.com', email_status = 'valid' where id = $1", [emer]);
  const jointGroup = newGroup();
  const joint = await svc.sendManual({ ownerId: niamh, clientId, recipientOwnerIds: [niamh, emer], templateKey: "friendly-reminder", subject: before.value.raw.subject, body: before.value.raw.body, sendGroupId: jointGroup });
  check(joint.ok && joint.value.messages.length === 2 && joint.value.messages.every((m) => m.status === "sent"), `both sent: ${JSON.stringify(joint)}`);
  const rows = (await testPool.query<{ owner_id: string; to_address: string; body_text: string; reply_token: string; send_group_id: string }>(
    "select owner_id::text, to_address, body_text, reply_token, send_group_id::text from message where send_group_id = $1 order by id", [jointGroup])).rows;
  check(rows.length === 2 && rows[0].to_address !== rows[1].to_address && rows[0].reply_token !== rows[1].reply_token, "two emails, two addresses, two reply tokens");
  check(rows.some((r) => r.body_text.includes("Dear Niamh")) && rows.some((r) => r.body_text.includes("Dear Emer")), "each is greeted by name");
  for (const id of [niamh, emer]) {
    const c = await svc.getConversation({ ownerId: id });
    check(c.ok && c.value.flatMap((g) => g.messages).length === 1, `owner ${id} has exactly one message in their conversation`);
  }
  check(outboxFiles(`manual:${jointGroup}:${niamh}`).length === 1 && outboxFiles(`manual:${jointGroup}:${emer}`).length === 1, "one file each");

  // ---- Sunday 22:00: a manual email still goes out, and takes no daily slot
  const fiona = await ownerId("Fiona Tierney");
  const sunday = await freezeClock("2026-11-29T22:00:00Z");
  const sundayGroup = newGroup();
  const night = await svc.sendManual({ ownerId: fiona, clientId, recipientOwnerIds: [fiona], subject: "A quick note", body: "Hello, just checking in.", sendGroupId: sundayGroup });
  check(night.ok && night.value.messages[0].status === "sent", `Sunday send: ${JSON.stringify(night)}`);
  const sentAt = await one<{ sent_at: Date }>("select sent_at from message where owner_id = $1", [fiona]);
  check(sentAt.sent_at.getTime() === sunday.getTime(), "sent at the app time, Sunday 22:00");
  check((await one<{ n: string }>("select count(*) as n from automation_daily_quota", [])).n === "0", "no automated-email slot used");
  check(outboxFiles(`manual:${sundayGroup}:${fiona}`).length === 1, "the file is in the outbox");

  await resetClock();
  console.log("manual-send: OK");
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
