// Attaching an unmatched reply by hand: it joins the owner's conversation once,
// stops automated email to that owner, and a second attach is refused.

import { check, testPool } from "./_lib/db";
import { freezeClock, importOriginal, ownerId, resetClock } from "./_lib/messaging";

async function main() {
  await importOriginal();
  const svc = await import("@/services/messaging");
  await freezeClock("2026-11-23T10:00:00Z");
  const ciaran = await ownerId("Ciarán O'Brien");
  const fiona = await ownerId("Fiona Tierney");

  await testPool.query(
    `insert into inbound_email (provider_email_id, svix_id, from_address, to_addresses, subject, text_body, received_at, match_result, unmatched_reason)
     values ('em_unmatched_1', 'svix_1', 'shared@example.com', '["reply@example.com"]', 'Re: your letter', 'Please call me', '2026-11-23T09:00:00Z', 'unmatched', 'sender_shared_by_owners')`,
  );
  const listed = await svc.listUnmatched();
  check(listed.ok && listed.value.length === 1 && listed.value[0].reason === "sender_shared_by_owners", "listed as unmatched");

  const [a, b] = await Promise.all([
    svc.attachUnmatched({ providerEmailId: "em_unmatched_1", ownerId: ciaran }),
    svc.attachUnmatched({ providerEmailId: "em_unmatched_1", ownerId: fiona }),
  ]);
  check([a, b].filter((r) => r.ok).length === 1, "only one attach succeeds");
  const loser = [a, b].find((r) => !r.ok);
  check(loser && !loser.ok && loser.code === "already_attached", `the other is already_attached: ${JSON.stringify(loser)}`);

  const winner = a.ok ? ciaran : fiona;
  const rows = await testPool.query("select source from message where inbound_email_id = 'em_unmatched_1' and owner_id = $1", [winner]);
  check(rows.rows.length === 1 && rows.rows[0].source === "unmatched_attach", "one attached message");
  const stopped = await testPool.query("select stopped_by_reply_at from owner where id = $1", [winner]);
  check(stopped.rows[0].stopped_by_reply_at !== null, "automated email stopped for that owner");
  const after = await svc.listUnmatched();
  check(after.ok && after.value.length === 0, "no longer listed");
  const convo = await svc.getConversation({ ownerId: winner });
  check(convo.ok && convo.value.some((g) => g.messages.some((m) => m.direction === "inbound")), "the reply shows in the conversation");

  await resetClock();
  console.log("unmatched-attach: OK");
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
