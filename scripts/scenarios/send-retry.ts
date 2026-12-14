// Manual sending that fails: a retry reuses the idempotency key and one email
// results; the owner turning do-not-contact in between cancels it; a permanent
// error fails the message until staff retry; a crash between the two
// transactions is made up by the retry sweep; retries stop after 5 attempts;
// a manual email is retried even on a Sunday night. An automated email that fails fails its enrollment, which staff
// retry (the same message, sent again) or skip past; one whose next retry would fall outside the sending window is
// failed instead of retried, and gives its daily slot back.
//
// The provider is replaced by an injectable sender (the real one is not
// touched), so failures can be scripted.

import { check, testPool } from "./_lib/db"; // first: points DATABASE_URL at the test database
import { EmailProviderError, type SendEmailRequest } from "@/lib/email";
import { withTx } from "@/db/tx";
import { chaseCanvas } from "./_lib/automation";
import { freezeClock, harbourClientId, importOriginal, newGroup, one, ownerId, resetClock } from "./_lib/messaging";

type Step = "ok" | "retryable" | "permanent";

async function main() {
  await importOriginal();
  const svc = await import("@/services/messaging");
  const owners = await import("@/services/owners");
  const db = await import("@/db/messaging");
  const clientId = await harbourClientId();

  // A script of outcomes: each call takes the next step; once empty, calls succeed.
  const calls: SendEmailRequest[] = [];
  let script: Step[] = [];
  svc.useSenderForTests(async (request) => {
    calls.push(request);
    const step = script.shift() ?? "ok";
    if (step === "retryable") throw new EmailProviderError("provider timed out", true);
    if (step === "permanent") throw new EmailProviderError("recipient refused", false);
    return { providerId: `fake_${calls.length}`, mode: "local", intendedTo: request.to, deliveredTo: request.to, sentAt: "2026-11-23T10:00:00.000Z" };
  });
  const callCount = (): number => calls.length;
  const reset = (steps: Step[]) => { calls.length = 0; script = steps; };
  const send = (owner: number, group = newGroup()) =>
    svc.sendManual({ ownerId: owner, clientId, recipientOwnerIds: [owner], subject: "A note", body: "Hello there.", sendGroupId: group });
  const message = (id: number) =>
    one<{ status: string; attempt_count: number; next_retry_at: Date | null; failure_reason: string | null; cancel_reason: string | null; idempotency_key: string }>(
      "select status, attempt_count, next_retry_at, failure_reason, cancel_reason, idempotency_key from message where id = $1", [id]);
  const attempts = async (id: number) =>
    (await testPool.query<{ outcome: string; idempotency_key: string }>("select outcome, idempotency_key from send_attempt where message_id = $1 order by attempt_no", [id])).rows;
  const timeline = async (id: number, type: string) =>
    (await testPool.query("select 1 from timeline_event where message_id = $1 and type = $2", [id, type])).rowCount ?? 0;

  const t0 = await freezeClock("2026-11-23T10:00:00Z"); // Monday 10:00
  const minutes = (n: number) => new Date(t0.getTime() + n * 60_000);

  // ---- 1. fails once, then succeeds: same key, two attempts, one sent message
  const ciaran = await ownerId("Ciarán O'Brien");
  reset(["retryable"]);
  const r1 = await send(ciaran);
  check(r1.ok && r1.value.messages[0].status === "sending", `first attempt fails, message waits: ${JSON.stringify(r1)}`);
  const id1 = r1.value.messages[0].messageId;
  let m = await message(id1);
  check(m.attempt_count === 1 && m.next_retry_at?.getTime() === minutes(1).getTime(), "retry due one minute later");
  const early = await svc.processRetries({ t: minutes(0), limit: 10 });
  check(early.attempted === 0, "nothing is due yet");
  const sweep = await svc.processRetries({ t: minutes(2), limit: 10 });
  check(sweep.attempted === 1 && sweep.failedOutsideWindow === 0, "one retry made");
  m = await message(id1);
  check(m.status === "sent" && m.attempt_count === 2 && m.next_retry_at === null, "message is sent after the retry");
  const at1 = await attempts(id1);
  check(at1.length === 2 && at1[0].outcome === "retryable_error" && at1[1].outcome === "success", "two send attempts recorded");
  check(at1.every((a) => a.idempotency_key === m.idempotency_key) && calls.every((c) => c.idempotencyKey === m.idempotency_key) && calls.length === 2, "same idempotency key on every call");
  check((await timeline(id1, "message.sent")) === 1, "sent is on the timeline");

  // ---- 2. do-not-contact between the failure and the retry: cancelled, nothing more sent
  const kevin = await ownerId("Kevin Kinsella");
  reset(["retryable"]);
  const r2 = await send(kevin);
  check(r2.ok && r2.value.messages[0].status === "sending", "waiting for a retry");
  const id2 = r2.value.messages[0].messageId;
  const dnc = await owners.setDoNotContact({ ownerId: kevin, dnc: true, reason: "asked by phone" });
  check(dnc.ok, "owner set to do not contact");
  await svc.processRetries({ t: minutes(2), limit: 10 });
  m = await message(id2);
  check(m.status === "cancelled" && m.cancel_reason === "dnc", `cancelled for do not contact: ${m.status}`);
  check(callCount() === 1, "the provider was not called again");
  check((await timeline(id2, "message.cancelled")) === 1, "cancellation is on the timeline");

  // ---- 3. a permanent error fails at once; staff retry and it is sent
  const fiona = await ownerId("Fiona Tierney");
  reset(["permanent"]);
  const r3 = await send(fiona);
  check(r3.ok && r3.value.messages[0].status === "failed", "permanent error: failed");
  const id3 = r3.value.messages[0].messageId;
  m = await message(id3);
  check(m.failure_reason === "recipient refused" && m.next_retry_at === null, "failure reason kept, no retry scheduled");
  check((await timeline(id3, "message.failed")) === 1, "failure is on the timeline");
  const retried = await svc.retryFailed({ messageId: id3 });
  check(retried.ok && retried.value.status === "sent", `retried: ${JSON.stringify(retried)}`);
  const at3 = await attempts(id3);
  check(at3.length === 2 && at3[0].outcome === "permanent_error" && at3[1].outcome === "success", "attempts: permanent error, then success");
  check(at3[0].idempotency_key === at3[1].idempotency_key, "same key on the staff retry");
  check((await timeline(id3, "message.retried")) === 1, "the retry is on the timeline");
  const notFailed = await svc.retryFailed({ messageId: id3 });
  check(!notFailed.ok && notFailed.code === "not_failed", "a sent message cannot be retried");

  // ---- 4. crash between transaction A and the provider call: the sweep sends it with the same key
  const emer = await ownerId("Emer O'Brien");
  await testPool.query("update owner set email = 'emer.obrien@example.com', email_raw = 'emer.obrien@example.com', email_status = 'valid' where id = $1", [emer]);
  reset([]);
  const key4 = `manual:${newGroup()}:${emer}`;
  const id4 = await withTx(async (tx) => {
    const id = await db.insertOutbound(tx, {
      ownerId: emer, clientId, source: "manual", templateKey: null, sendGroupId: null, subject: "A note", bodyText: "Hello there.",
      toAddress: "emer.obrien@example.com", replyToken: "a".repeat(32), idempotencyKey: key4, at: t0,
    });
    check(id !== null, "message inserted");
    return id;
  });
  check(callCount() === 0 && (await message(id4)).status === "sending", "after A the message waits, nothing sent");
  const crash = await svc.processRetries({ t: minutes(1), limit: 10 });
  check(crash.attempted === 1, "the sweep picks it up");
  check((await message(id4)).status === "sent" && callCount() === 1 && calls[0].idempotencyKey === key4, "sent with the stored key");

  // ---- 5. five failures end in max_attempts
  const target = await ownerId("Niamh Kelly");
  reset(["retryable", "retryable", "retryable", "retryable", "retryable"]);
  const r5 = await send(target);
  check(r5.ok && r5.value.messages[0].status === "sending", "first of five failures");
  const id5 = r5.value.messages[0].messageId;
  const gaps: number[] = [];
  for (let guard = 0; guard < 6; guard++) {
    m = await message(id5);
    if (m.status !== "sending") break;
    gaps.push(m.next_retry_at!.getTime());
    await svc.processRetries({ t: m.next_retry_at!, limit: 10 });
  }
  m = await message(id5);
  check(m.status === "failed" && m.attempt_count === 5 && m.failure_reason?.startsWith("max_attempts"), `ends failed after 5 attempts: ${m.status} ${m.failure_reason}`);
  check(gaps.length === 4 && gaps.slice(1).every((g, i) => g > gaps[i]), "backoff grows");
  check((await attempts(id5)).length === 5, "five attempts recorded");

  // ---- 6. a manual email is retried on a Sunday night (automated ones would not be)
  const sunday = await freezeClock("2026-11-29T22:00:00Z");
  reset(["retryable"]);
  const r6 = await send(ciaran);
  check(r6.ok && r6.value.messages[0].status === "sending", "failed on Sunday night");
  const id6 = r6.value.messages[0].messageId;
  m = await message(id6);
  check(m.next_retry_at?.getTime() === sunday.getTime() + 60_000, "retry still due after one minute");
  await svc.processRetries({ t: new Date(sunday.getTime() + 2 * 60_000), limit: 10 });
  check((await message(id6)).status === "sent", "retried and sent");

  // ---- 7. automated email: the enrollment fails with the message; staff retry or skip
  const auto = await import("@/services/automation");
  const created = await auto.createDraft({ name: "Chase" });
  check(created.ok, "draft");
  const automationId = created.value.automationId;
  check((await auto.saveDraft({ automationId, name: "Chase", canvas: chaseCanvas })).ok, "canvas saved");
  check((await auto.activateAutomation({ automationId })).ok, "live");
  const enrollment = (id: number) =>
    one<{ status: string; current_step_id: string; failure_reason: string | null }>(
      "select status, current_step_id, failure_reason from automation_enrollment where id = $1", [id]);
  const join = async (owner: number): Promise<number> => {
    const r = await auto.enrollOwners({ automationId, clientId, ownerIds: [owner], includeCoOwners: false });
    check(r.ok && r.value.enrolled.length === 1, "joined");
    return Number.parseInt((await one<{ id: string }>("select id::text from automation_enrollment where owner_id = $1 and automation_id = $2", [owner, automationId])).id, 10);
  };
  const stepMessages = async (enrollmentId: number) =>
    (await testPool.query<{ id: string; step_id: string; status: string }>(
      "select id::text, step_id, status from message where enrollment_id = $1 order by step_id", [enrollmentId])).rows;
  const slots = async (owner: number) =>
    (await testPool.query("select 1 from automation_daily_quota where owner_id = $1", [owner])).rowCount ?? 0;

  const monday = await freezeClock("2026-11-30T10:00:00Z");
  const colm = await ownerId("Colm Keane");
  const ec = await join(colm);
  reset(["permanent"]);
  check((await auto.processEnrollment({ enrollmentId: ec, t: monday })).ok, "processed");
  let en = await enrollment(ec);
  check(en.status === "failed" && en.failure_reason !== null && en.current_step_id === "m1", `the enrollment fails with its email: ${JSON.stringify(en)}`);
  let msgs = await stepMessages(ec);
  check(msgs.length === 1 && msgs[0].status === "failed" && (await slots(colm)) === 0, "one failed message, its slot given back");
  const failedId = Number.parseInt(msgs[0].id, 10);
  // retryEnrollment: the same message is sent again, no second message is made
  const before = (await attempts(failedId)).length;
  const again = await auto.retryEnrollment({ enrollmentId: ec });
  check(again.ok, "retry accepted");
  check((await enrollment(ec)).status === "running", "running again");
  check((await auto.processEnrollment({ enrollmentId: ec, t: monday })).ok, "processed");
  msgs = await stepMessages(ec);
  check(msgs.filter((x) => x.step_id === "m1").length === 1 && Number.parseInt(msgs[0].id, 10) === failedId, "no new message for the step");
  check(msgs[0].status === "sent" && (await attempts(failedId)).length >= before + 1, "the same message was sent");
  check((await enrollment(ec)).current_step_id === "m2", "the enrollment moved on");

  const tadhg = await ownerId("Tadhg Kavanagh");
  const et = await join(tadhg);
  reset(["permanent"]);
  check((await auto.processEnrollment({ enrollmentId: et, t: monday })).ok, "processed");
  check((await enrollment(et)).status === "failed", "failed again");
  const skipped = await auto.skipFailedStep({ enrollmentId: et });
  check(skipped.ok, "skip accepted");
  en = await enrollment(et);
  check(en.status === "running" && en.current_step_id === "m2", `skipped to the next step: ${JSON.stringify(en)}`);
  msgs = await stepMessages(et);
  check(msgs.length === 1 && msgs[0].step_id === "m1" && msgs[0].status === "failed", "the skipped email stays failed");
  const cannotSkip = await auto.skipFailedStep({ enrollmentId: et });
  check(!cannotSkip.ok && cannotSkip.code === "not_failed", "only a failed enrollment can skip");
  check((await auto.processEnrollment({ enrollmentId: et, t: monday })).ok, "processed");
  msgs = await stepMessages(et);
  check(msgs.length === 2 && msgs[1].step_id === "m2" && msgs[1].status === "sent", "the next step's email went out");

  // ---- 8. the retry that would fall after 20:00 is not made
  const deirdre = await ownerId("Deirdre Dunne");
  const ed = await join(deirdre);
  reset(["retryable", "retryable", "retryable", "retryable"]);
  const at = (hhmm: string) => new Date(`2026-11-30T${hhmm}:00Z`);
  await freezeClock("2026-11-30T19:09:00Z");
  check((await auto.processEnrollment({ enrollmentId: ed, t: at("19:09") })).ok, "first attempt");
  const mid = Number.parseInt((await stepMessages(ed))[0].id, 10);
  for (const when of ["19:10", "19:15"]) {
    check((await svc.processRetries({ t: at(when), limit: 10 })).attempted === 1, `retry at ${when}`);
  }
  m = await message(mid);
  check(m.status === "sending" && m.attempt_count === 3 && m.next_retry_at?.getTime() === at("19:30").getTime(), "the fourth try is due at 19:30");
  check((await slots(deirdre)) === 1, "the slot is held while it is still being retried");
  await freezeClock("2026-11-30T19:30:00Z");
  const last = await svc.processRetries({ t: at("19:30"), limit: 10 });
  check(last.attempted === 1 && last.failedOutsideWindow === 1, `19:30 fails and the next try (20:30) is not made: ${JSON.stringify(last)}`);
  m = await message(mid);
  check(m.status === "failed" && m.failure_reason === "retry_outside_window" && m.next_retry_at === null, `the email failed: ${JSON.stringify(m)}`);
  check((await slots(deirdre)) === 0, "its slot is deleted");
  en = await enrollment(ed);
  check(en.status === "failed" && en.failure_reason === "retry_outside_window", `the enrollment failed: ${JSON.stringify(en)}`);
  check(callCount() === 4, "four provider calls, no fifth");
  check((await svc.processRetries({ t: at("20:31"), limit: 10 })).attempted === 0, "nothing is retried later");

  // a first failure at 19:59 would retry at 20:00: failed straight away
  const clodagh = await ownerId("Clodagh Brennan");
  const ecl = await join(clodagh);
  reset(["retryable"]);
  await freezeClock("2026-11-30T19:59:00Z");
  check((await auto.processEnrollment({ enrollmentId: ecl, t: at("19:59") })).ok, "processed at 19:59");
  m = await message(Number.parseInt((await stepMessages(ecl))[0].id, 10));
  check(m.status === "failed" && m.failure_reason === "retry_outside_window" && (await slots(clodagh)) === 0, "19:59 failure: no retry at 20:00");
  check((await enrollment(ecl)).status === "failed", "and its enrollment failed");

  svc.useSenderForTests(null);
  await resetClock();
  console.log("send-retry: OK");
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
