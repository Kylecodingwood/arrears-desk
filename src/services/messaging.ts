// Outgoing email: manual sends, the send itself, retries. This is the only
// file that calls the email provider. Every send is three steps: transaction A
// (insert the message as `sending`), the provider call (outside any
// transaction), transaction B (record the attempt and the outcome). A crash
// between A and B leaves a `sending` message due for a retry that reuses the
// same idempotency key, so the owner still gets one email.
import { randomBytes } from "node:crypto";

import {
  claimQuota, claimRetries, countAttempts, failEnrollment, findLiveByIdempotencyKey, getOutbound, holdEnrollment,
  findOutboundByProviderIds, findOutboundByReplyTokens, findOwnerIdsByEmail, getStoredInbound, insertInboundEmail,
  insertInboundMessage, insertOutbound, listClientNames, listConversation, listUnmatchedEmails,
  lockOutbound, markOwnerStoppedByReply, quotaDateOf, recordAttempt, releaseQuota, scheduleRetry, setMessageStatus,
  type UnmatchedEmail, type ConversationRow, type MessageChange, type MessageSource, type MessageStatus,
} from "@/db/messaging";
import { findStepMessage, getAutomationRecord, getEnrollment } from "@/db/automation";
import { getCommitment, listCoveredReceivables, listInstalments, unitIdsOfCommitment } from "@/db/commitment";
import { listCoOwners, listOwnerships, listReceivablesOfUnits } from "@/db/ledger";
import { getOwnerRecord, lockOwner, type OwnerRecord } from "@/db/owners";
import { ConflictError, withTx, type Tx } from "@/db/tx";
import { bareAddress, inReplyToIds, matchInbound, replyTokens } from "@/domain/inbound";
import { canEmail, type BlockedReason, type EligibilityOwner, type EmailKind } from "@/domain/eligibility";
import { recipientsForUnit } from "@/domain/recipients";
import { inSendWindow, nextRetry, type SendSource } from "@/domain/retry";
import { placeholdersIn, render, templateVars, type TemplateVars } from "@/domain/templates";
import { EmailProviderError, getReceivedEmail, sendEmail, type ReceivedEmail, type SendEmailRequest, type SendEmailResult } from "@/lib/email";
import { now } from "@/lib/clock";
import { irishDate } from "@/lib/irish-time";
import { log } from "@/lib/log";
import { fail, ok, type Failure, type Result } from "@/lib/result";
import { listTemplates } from "@/lib/templates";
import { reevaluateOwner } from "@/services/automation";
import { appendTimeline } from "@/services/timeline";

// ---------------------------------------------------------------- provider and helpers

type Sender = (request: SendEmailRequest) => Promise<SendEmailResult>;
let sender: Sender = sendEmail;

/** Tests only: replace the provider call (for example to fail once, then succeed). `null` restores the real one. */
export function useSenderForTests(next: Sender | null): void {
  sender = next ?? sendEmail;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Real (not app) time, for the provider's 24-hour de-duplication window. */
const realNow = (): Date => new Date(performance.timeOrigin + performance.now());

const eligibilityOf = (o: OwnerRecord): EligibilityOwner => ({
  email: o.email, dnc: o.dnc, automationPaused: o.automationPaused, stoppedByReply: o.stoppedByReplyAt !== null,
  mergedIntoOwnerId: o.mergedIntoOwnerId,
});

const kindOf = (source: MessageSource): EmailKind =>
  source === "automation" ? "automation" : source === "commitment_confirmation" ? "confirmation" : "manual";

const retrySourceOf = (source: MessageSource): SendSource => kindOf(source);

const REASON_TEXT: Record<BlockedReason, string> = {
  dnc: "this owner is marked do not contact (rule 5)",
  no_usable_email: "this owner has no usable email address",
  merged: "this owner was merged into another",
  paused: "automated email is paused for this owner",
  stopped_by_reply: "this owner replied, so automated email is stopped",
};

const blockedFailure = (ownerId: number, reason: BlockedReason): Failure =>
  fail(`owner_${reason}`, `Cannot email this owner: ${REASON_TEXT[reason]}.`, { ownerId });

/** The reply address: the token is how an answer finds its way back to this message. */
function replyAddress(token: string): string {
  const domain = process.env.EMAIL_RECEIVING_DOMAIN?.trim() || "reply.arrears-desk.test";
  return `reply+${token}@${domain}`;
}

async function inTx<T>(fn: (tx: Tx) => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await withTx(fn);
  } catch (error) {
    if (error instanceof ConflictError) return fail("conflict", "This was changed by someone else. Reload and try again.");
    throw error;
  }
}

// ---------------------------------------------------------------- template values

async function templateValuesFor(
  owner: OwnerRecord,
  clientId: number,
  today: string,
  /** For a commitment confirmation: its instalments, and the Receivables it covers (the email is about those). */
  commitment?: { instalments: Array<{ dueDate: string; amountCents: number }>; receivableIds: number[] },
): Promise<Result<TemplateVars>> {
  const held = (await listOwnerships([owner.id])).filter((o) => o.endedAt === null && o.clientId === clientId && !o.archived);
  if (held.length === 0) return fail("owner_not_in_client", `${owner.displayName} holds no current unit at this client.`, { ownerId: owner.id });
  const receivables = await listReceivablesOfUnits(held.map((o) => o.unitId));
  const open = receivables.filter((r) => r.outstandingCents > 0);
  const covered = commitment ? receivables.filter((r) => commitment.receivableIds.includes(r.id)) : [];
  const about = covered.length > 0 ? covered : open.length > 0 ? open : receivables;
  const unitOf = (unitId: number) => held.find((o) => o.unitId === unitId) ?? held[0];
  return ok(
    templateVars({
      ownerName: owner.displayName,
      clientName: held[0].clientName,
      receivables: about.map((r) => ({
        developmentName: unitOf(r.unitId).developmentName, unitRef: unitOf(r.unitId).unitRef,
        outstandingCents: r.outstandingCents, dueDate: r.dueDate,
      })),
      balanceCents: receivables.reduce((sum, r) => sum + r.outstandingCents, 0),
      today,
      commitment: commitment ? { instalments: commitment.instalments } : undefined,
    }),
  );
}

async function loadTemplate(key: string): Promise<{ subject: string; body: string } | null> {
  const found = (await listTemplates()).find((tpl) => tpl.id === key);
  return found ? { subject: found.subject, body: found.body } : null;
}

// ---------------------------------------------------------------- preview

export type PreviewRecipient = { ownerId: number; name: string; email?: string; blockedReason?: BlockedReason };

export async function previewManualSend(input: {
  ownerId: number;
  clientId: number;
  templateKey?: string;
  subject?: string;
  body?: string;
}): Promise<
  Result<{
    recipients: PreviewRecipient[];
    rendered: { subject: string; body: string };
    /** The text before values were filled in; send this (not `rendered`) so each co-owner gets their own greeting. */
    raw: { subject: string; body: string };
  }>
> {
  const t = await now();
  const owner = await getOwnerRecord(input.ownerId);
  if (!owner) return fail("owner_not_found", `Owner ${input.ownerId} does not exist`);

  let raw: { subject: string; body: string };
  if (input.subject !== undefined && input.body !== undefined) raw = { subject: input.subject, body: input.body };
  else if (input.templateKey !== undefined) {
    const template = await loadTemplate(input.templateKey);
    if (!template) return fail("template_not_found", `There is no template called ${input.templateKey}.`);
    raw = template;
  } else return fail("nothing_to_send", "Choose a template or write a subject and a message.");

  const values = await templateValuesFor(owner, input.clientId, irishDate(t));
  if (!values.ok) return values;
  const rendered = render(raw, values.value);
  if (!rendered.ok) return fail("missing_values", `No value for: ${rendered.missing.join(", ")}.`, { missing: rendered.missing });

  // Joint owners: everyone who holds a unit of this client together with this owner.
  const held = (await listOwnerships([owner.id])).filter((o) => o.endedAt === null && o.clientId === input.clientId && !o.archived);
  const coOwners = await listCoOwners(held.map((o) => o.unitId));
  const ids = [owner.id, ...coOwners.map((c) => c.ownerId).filter((id) => id !== owner.id)];
  const records: OwnerRecord[] = [];
  for (const id of [...new Set(ids)]) {
    const record = await getOwnerRecord(id);
    if (record) records.push(record);
  }
  const verdicts = recipientsForUnit(records.map((r) => ({ ownerId: r.id, ...eligibilityOf(r) })), "manual");
  const recipients: PreviewRecipient[] = records.map((r) => {
    const sendable = verdicts.recipients.find((v) => v.ownerId === r.id);
    const skipped = verdicts.skipped.find((v) => v.ownerId === r.id);
    return sendable
      ? { ownerId: r.id, name: r.displayName, email: sendable.email }
      : { ownerId: r.id, name: r.displayName, blockedReason: skipped?.reason };
  });
  return ok({ recipients, rendered: { subject: rendered.subject, body: rendered.body }, raw });
}

// ---------------------------------------------------------------- manual send

export async function sendManual(input: {
  ownerId: number;
  clientId: number;
  recipientOwnerIds: number[];
  templateKey?: string;
  /** May still hold {{placeholders}}: they are filled in for each recipient separately. */
  subject: string;
  body: string;
  sendGroupId: string;
}): Promise<Result<{ messages: Array<{ ownerId: number; messageId: number; status: MessageStatus }> }>> {
  const t = await now();
  if (!UUID.test(input.sendGroupId)) return fail("invalid_send_group", "The send group id must be a uuid.");
  if (input.subject.trim() === "" || input.body.trim() === "") return fail("nothing_to_send", "Write a subject and a message.");
  const template = input.templateKey === undefined ? null : await loadTemplate(input.templateKey);
  if (input.templateKey !== undefined && !template) return fail("template_not_found", `There is no template called ${input.templateKey}.`);

  // Everything is checked before anything is sent, so a refusal sends nothing.
  const prepared: Array<{ owner: OwnerRecord; subject: string; body: string }> = [];
  for (const ownerId of [...new Set([input.ownerId, ...input.recipientOwnerIds])]) {
    const owner = await getOwnerRecord(ownerId);
    if (!owner) return fail("owner_not_found", `Owner ${ownerId} does not exist`);
    const verdict = canEmail(eligibilityOf(owner), "manual");
    if (!verdict.ok) return blockedFailure(ownerId, verdict.reason);
    const values = await templateValuesFor(owner, input.clientId, irishDate(t));
    if (!values.ok) return values;
    const rendered = render({ subject: input.subject, body: input.body }, values.value);
    if (!rendered.ok) {
      const names = rendered.missing;
      const stillOpen = placeholdersIn(`${input.subject}\n${input.body}`).filter((n) => names.includes(n));
      return fail("missing_values", `No value for ${stillOpen.join(", ")} for ${owner.displayName}.`, { ownerId, missing: names });
    }
    prepared.push({ owner, subject: rendered.subject, body: rendered.body });
  }

  const messages: Array<{ ownerId: number; messageId: number; status: MessageStatus }> = [];
  for (const { owner, subject, body } of prepared) {
    const key = `manual:${input.sendGroupId}:${owner.id}`;
    const created = await inTx<{ messageId: number | null }>(async (tx) => {
      const locked = await lockOwner(tx, owner.id);
      if (!locked) return fail("owner_not_found", `Owner ${owner.id} does not exist`);
      const verdict = canEmail(eligibilityOf(locked), "manual");
      if (!verdict.ok || locked.email === null) return blockedFailure(owner.id, verdict.ok ? "no_usable_email" : verdict.reason);
      const messageId = await insertOutbound(tx, {
        ownerId: owner.id, clientId: input.clientId, source: template ? "template" : "manual",
        templateKey: input.templateKey ?? null, sendGroupId: input.sendGroupId, subject, bodyText: body,
        toAddress: locked.email, replyToken: randomBytes(16).toString("hex"), idempotencyKey: key, at: t,
      });
      return ok({ messageId });
    });
    if (!created.ok) return fail(created.code, created.message, { ...(typeof created.detail === "object" ? created.detail : {}), sent: messages });
    if (created.value.messageId === null) {
      // The same send was already made (a second click): report what the first one did.
      const first = await findLiveByIdempotencyKey(key);
      if (first) messages.push({ ownerId: owner.id, messageId: first.id, status: first.status });
      continue;
    }
    const sent = await attemptSendAt(created.value.messageId, t);
    messages.push({ ownerId: owner.id, messageId: created.value.messageId, status: sent.ok ? sent.value.status : "sending" });
  }
  return ok({ messages });
}

// ---------------------------------------------------------------- the send

type Attempted = { status: MessageStatus; failure?: string };

export async function attemptSend(input: { messageId: number }): Promise<Result<{ status: MessageStatus }>> {
  const result = await attemptSendAt(input.messageId, await now());
  return result.ok ? ok({ status: result.value.status }) : result;
}

/** Re-checks who may be emailed (and, for automation, the sending window), calls the provider once, records the outcome. */
async function attemptSendAt(messageId: number, t: Date): Promise<Result<Attempted>> {
  const message = await getOutbound(messageId);
  if (!message) return fail("message_not_found", `Message ${messageId} does not exist`);
  if (message.status !== "sending") return ok({ status: message.status });
  const owner = await getOwnerRecord(message.ownerId);
  if (!owner) return fail("owner_not_found", `Owner ${message.ownerId} does not exist`);

  const verdict = canEmail(eligibilityOf(owner), kindOf(message.source));
  if (!verdict.ok) {
    const reason = verdict.reason;
    return inTx(async (tx) => ok({ status: await cancelMessage(tx, { messageId, reason, t }) }));
  }

  const quotaDate = message.source === "automation" ? ((await quotaDateOf(messageId)) ?? irishDate(t)) : undefined;
  if (quotaDate !== undefined && (!inSendWindow(t) || irishDate(t) !== quotaDate)) {
    return inTx(async (tx) => ok({ status: await markFailed(tx, { messageId, reason: "retry_outside_window", t }), failure: "retry_outside_window" }));
  }

  const attemptNo = message.attemptCount + 1;
  let providerId: string | null = null;
  let error: { message: string; retryable: boolean } | null = null;
  try {
    const sentMail = await sender({
      to: message.toAddress, subject: message.subject, text: message.bodyText, replyTo: replyAddress(message.replyToken),
      idempotencyKey: message.idempotencyKey, reference: `message:${message.id}`,
    });
    providerId = sentMail.providerId;
  } catch (thrown) {
    error = {
      message: thrown instanceof Error ? thrown.message : String(thrown),
      retryable: thrown instanceof EmailProviderError ? thrown.retryable : true,
    };
  }
  const real = realNow();
  await log(error ? "warn" : "info", "email.send", {
    messageId, ownerId: message.ownerId, idempotencyKey: message.idempotencyKey, attemptNo,
    outcome: error ? (error.retryable ? "retryable_error" : "permanent_error") : "success",
  });

  const attemptFields = { attemptCount: attemptNo, firstAttemptAt: t, firstAttemptRealAt: real };
  return inTx<Attempted>(async (tx) => {
    const current = await lockOutbound(tx, messageId);
    if (!current || current.status !== "sending") throw new ConflictError(`message ${messageId} is no longer sending`);
    if (providerId !== null) {
      await recordAttempt(tx, { messageId, attemptNo, idempotencyKey: message.idempotencyKey, at: t, outcome: "success", errorMessage: null, providerMessageId: providerId });
      await setMessageStatus(tx, messageId, "sending", "sent", { sentAt: t, providerMessageId: providerId, ...attemptFields });
      await appendTimeline({
        tx, ownerId: message.ownerId, type: "message.sent", at: t, refs: { messageId }, summary: message.subject,
        payload: { attempts: attemptNo, source: message.source },
      });
      return ok<Attempted>({ status: "sent" });
    }
    const failure = error ?? { message: "unknown error", retryable: true };
    await recordAttempt(tx, {
      messageId, attemptNo, idempotencyKey: message.idempotencyKey, at: t,
      outcome: failure.retryable ? "retryable_error" : "permanent_error", errorMessage: failure.message, providerMessageId: null,
    });
    const decision = nextRetry({
      attemptCount: attemptNo, firstAttemptRealAt: current.firstAttemptRealAt ?? real, realNow: real, t,
      error: { retryable: failure.retryable }, source: retrySourceOf(message.source), quotaDate,
    });
    if ("retryAt" in decision) {
      await scheduleRetry(tx, messageId, { nextRetryAt: decision.retryAt, ...attemptFields });
      return ok<Attempted>({ status: "sending" });
    }
    const reason =
      decision.fail === "permanent" ? failure.message
      : decision.fail === "max_attempts" ? `max_attempts: ${failure.message}`
      : decision.fail;
    const status = await markFailed(tx, { messageId, reason, t, fields: attemptFields });
    return ok<Attempted>({ status, failure: decision.fail });
  });
}

// ---------------------------------------------------------------- end states (inside the caller's transaction)

/** sending -> failed. Frees the day's automation slot; the automation's enrollment fails with it. */
export async function markFailed(
  tx: Tx,
  input: { messageId: number; reason: string; t: Date; fields?: MessageChange },
): Promise<MessageStatus> {
  const message = await lockOutbound(tx, input.messageId);
  if (!message) throw new ConflictError(`message ${input.messageId} does not exist`);
  if (message.status !== "sending") return message.status;
  await setMessageStatus(tx, input.messageId, "sending", "failed", { ...input.fields, failureReason: input.reason });
  await releaseQuota(tx, input.messageId);
  await appendTimeline({
    tx, ownerId: message.ownerId, type: "message.failed", at: input.t, refs: { messageId: input.messageId },
    summary: input.reason, payload: { reason: input.reason, source: message.source },
  });
  if (message.enrollmentId !== null && (await failEnrollment(tx, message.enrollmentId, input.reason, input.t))) {
    await appendTimeline({
      tx, ownerId: message.ownerId, type: "enrollment.failed", at: input.t,
      refs: { messageId: input.messageId, enrollmentId: message.enrollmentId }, summary: input.reason, payload: { reason: input.reason },
    });
  }
  return "failed";
}

/** sending -> cancelled (the owner may no longer be emailed). Frees the slot; the automation's enrollment is held. */
export async function cancelMessage(
  tx: Tx,
  input: { messageId: number; reason: BlockedReason; t: Date },
): Promise<MessageStatus> {
  const message = await lockOutbound(tx, input.messageId);
  if (!message) throw new ConflictError(`message ${input.messageId} does not exist`);
  if (message.status !== "sending") return message.status;
  await setMessageStatus(tx, input.messageId, "sending", "cancelled", { cancelReason: input.reason });
  await releaseQuota(tx, input.messageId);
  await appendTimeline({
    tx, ownerId: message.ownerId, type: "message.cancelled", at: input.t, refs: { messageId: input.messageId },
    summary: REASON_TEXT[input.reason], payload: { reason: input.reason, source: message.source },
  });
  if (message.enrollmentId !== null && (await holdEnrollment(tx, message.enrollmentId, input.reason, REASON_TEXT[input.reason], input.t))) {
    await appendTimeline({
      tx, ownerId: message.ownerId, type: "enrollment.held", at: input.t,
      refs: { messageId: input.messageId, enrollmentId: message.enrollmentId }, summary: REASON_TEXT[input.reason], payload: { code: input.reason },
    });
  }
  return "cancelled";
}

// ---------------------------------------------------------------- retries

/** Sends again every `sending` message whose retry time has come (called on each tick). */
export async function processRetries(input: {
  t: Date;
  limit: number;
}): Promise<{ attempted: number; failedOutsideWindow: number }> {
  const ids = await withTx((tx) => claimRetries(tx, input.t, input.limit));
  let failedOutsideWindow = 0;
  for (const id of ids) {
    const result = await attemptSendAt(id, input.t);
    if (result.ok && result.value.failure === "retry_outside_window") failedOutsideWindow += 1;
  }
  return { attempted: ids.length, failedOutsideWindow };
}

/** Staff retry a failed message: same idempotency key, then one more attempt right away. */
export async function retryFailed(input: { messageId: number }): Promise<Result<{ status: MessageStatus }>> {
  const t = await now();
  const real = realNow();
  const moved = await inTx<null>(async (tx) => {
    const message = await lockOutbound(tx, input.messageId);
    if (!message) return fail("message_not_found", `Message ${input.messageId} does not exist`);
    if (message.status !== "failed") return fail("not_failed", "Only a failed message can be retried.", { status: message.status });
    if (message.source === "automation") {
      const claimed = await claimQuota(tx, { ownerId: message.ownerId, irishDate: irishDate(t), messageId: message.id, at: t });
      if (!claimed) return fail("daily_cap", "This owner already has an automated email today; try again tomorrow.");
    }
    await setMessageStatus(tx, message.id, "failed", "sending", { nextRetryAt: t });
    const late = message.firstAttemptRealAt !== null && real.getTime() - message.firstAttemptRealAt.getTime() > DEDUPE_WINDOW_MS;
    await appendTimeline({
      tx, ownerId: message.ownerId, type: "message.retried", at: t, refs: { messageId: message.id },
      summary: late ? "retried after the provider's 24-hour de-duplication window" : message.subject,
      payload: { afterDedupeWindow: late, attempts: message.attemptCount },
    });
    return ok(null);
  });
  if (!moved.ok) return moved;
  return attemptSend({ messageId: input.messageId });
}

// ---------------------------------------------------------------- automated email

/** Thrown inside transaction A to undo the new message when the owner's slot for the day is already taken. */
class SlotTaken extends Error {}

export type AutomationSendOutcome = "sent" | "sending" | "failed" | "deferred_cap" | "deferred_window" | "blocked";

export type AutomationSendResult = {
  outcome: AutomationSendOutcome;
  messageId?: number;
  /** When the outcome is `sending`: the message's next retry. */
  nextRetryAt?: Date | null;
  /** When the outcome is `blocked`: why this owner may not be emailed. */
  blockedReason?: BlockedReason;
};

async function outcomeOfStatus(messageId: number, status: MessageStatus): Promise<AutomationSendResult> {
  if (status === "sent") return { outcome: "sent", messageId };
  if (status === "failed") return { outcome: "failed", messageId };
  if (status === "cancelled") return { outcome: "blocked", messageId };
  return { outcome: "sending", messageId, nextRetryAt: (await getOutbound(messageId))?.nextRetryAt ?? null };
}

/**
 * Sends one Send step of an enrollment, once. The idempotency key is
 * `auto:{enrollment}:{step}`: asking again finds the message already made (and
 * retries it when it failed) instead of making a second. Rule 9: only inside the
 * sending window, and only if the owner has no automated email today.
 */
export async function sendAutomationStep(input: {
  enrollmentId: number;
  stepId: string;
  t: Date;
}): Promise<Result<AutomationSendResult>> {
  const { t } = input;
  const enrollment = await getEnrollment(input.enrollmentId);
  if (!enrollment) return fail("enrollment_not_found", `Enrollment ${input.enrollmentId} does not exist`);

  const existing = await findStepMessage(enrollment.id, input.stepId);
  if (existing) {
    if (existing.status === "sent") return ok({ outcome: "sent", messageId: existing.id });
    if (existing.status === "sending") return ok({ outcome: "sending", messageId: existing.id, nextRetryAt: existing.nextRetryAt });
    // Failed earlier and staff asked for another go: the same message, sent again today.
    if (!inSendWindow(t)) return ok({ outcome: "deferred_window" });
    const retried = await retryFailed({ messageId: existing.id });
    if (!retried.ok) return retried.code === "daily_cap" ? ok({ outcome: "deferred_cap" }) : retried;
    return ok(await outcomeOfStatus(existing.id, retried.value.status));
  }
  if (!inSendWindow(t)) return ok({ outcome: "deferred_window" });

  const automation = await getAutomationRecord(enrollment.automationId);
  const step = automation?.graph?.steps[input.stepId];
  if (!automation || !step || step.type !== "send") return fail("step_not_found", `Step ${input.stepId} is not a Send step of this automation`);
  const owner = await getOwnerRecord(enrollment.ownerId);
  if (!owner) return fail("owner_not_found", `Owner ${enrollment.ownerId} does not exist`);
  const verdict = canEmail(eligibilityOf(owner), "automation");
  if (!verdict.ok) return ok({ outcome: "blocked", blockedReason: verdict.reason });
  const values = await templateValuesFor(owner, enrollment.clientId, irishDate(t));
  if (!values.ok) return values;
  const rendered = render({ subject: step.subject, body: step.body }, values.value);
  if (!rendered.ok) return fail("missing_values", `No value for: ${rendered.missing.join(", ")}.`, { missing: rendered.missing });

  const key = `auto:${enrollment.id}:${input.stepId}`;
  let created: Result<{ messageId: number | null; blockedReason?: BlockedReason }>;
  try {
    // A: the message (sending) and the owner's slot for the day, together or not at all.
    created = await inTx<{ messageId: number | null; blockedReason?: BlockedReason }>(async (tx) => {
      const locked = await lockOwner(tx, owner.id);
      if (!locked) return fail("owner_not_found", `Owner ${owner.id} does not exist`);
      const again = canEmail(eligibilityOf(locked), "automation");
      if (!again.ok || locked.email === null) return ok({ messageId: null, blockedReason: again.ok ? "no_usable_email" : again.reason });
      const messageId = await insertOutbound(tx, {
        ownerId: owner.id, clientId: enrollment.clientId, source: "automation", templateKey: null, sendGroupId: null,
        subject: rendered.subject, bodyText: rendered.body, toAddress: locked.email, replyToken: randomBytes(16).toString("hex"),
        idempotencyKey: key, automation: { automationId: automation.id, enrollmentId: enrollment.id, stepId: input.stepId }, at: t,
      });
      if (messageId === null) return ok({ messageId: null });
      if (!(await claimQuota(tx, { ownerId: owner.id, irishDate: irishDate(t), messageId, at: t }))) throw new SlotTaken();
      return ok({ messageId });
    });
  } catch (error) {
    if (error instanceof SlotTaken) return ok({ outcome: "deferred_cap" });
    throw error;
  }
  if (!created.ok) return created;
  if (created.value.messageId === null) {
    if (created.value.blockedReason) return ok({ outcome: "blocked", blockedReason: created.value.blockedReason });
    // Another process made it between our look and our insert: report what it is.
    const made = await findStepMessage(enrollment.id, input.stepId);
    return made ? ok(await outcomeOfStatus(made.id, made.status)) : fail("conflict", "This was changed by someone else. Try again.");
  }
  const sent = await attemptSendAt(created.value.messageId, t);
  if (!sent.ok) return sent;
  return ok(await outcomeOfStatus(created.value.messageId, sent.value.status));
}

// ---------------------------------------------------------------- conversation

export type ConversationMessage = ConversationRow & { attempts: number; replies: ConversationRow[] };
export type ConversationGroup = { clientId: number | null; clientName: string | null; messages: ConversationMessage[] };

/** The owner's messages by Client; a reply sits under the email it answers. Replies that answer nothing go to the group with no Client. */
export async function getConversation(input: { ownerId: number }): Promise<Result<ConversationGroup[]>> {
  const owner = await getOwnerRecord(input.ownerId);
  if (!owner) return fail("owner_not_found", `Owner ${input.ownerId} does not exist`);
  const rows = await listConversation(input.ownerId);
  const attempts = new Map<number, number>();
  for (const r of rows) if (r.direction === "outbound") attempts.set(r.id, await countAttempts(r.id));

  const entries = new Map<number, ConversationMessage>();
  const groups = new Map<number | null, ConversationMessage[]>();
  const place = (clientId: number | null, message: ConversationMessage) => {
    const list = groups.get(clientId) ?? [];
    list.push(message);
    groups.set(clientId, list);
  };
  for (const r of rows) {
    if (r.direction === "outbound") {
      const entry = { ...r, attempts: attempts.get(r.id) ?? 0, replies: [] };
      entries.set(r.id, entry);
      place(r.clientId, entry);
    }
  }
  for (const r of rows) {
    if (r.direction !== "inbound") continue;
    const parent = r.inReplyToMessageId === null ? undefined : entries.get(r.inReplyToMessageId);
    if (parent) parent.replies.push(r);
    else place(null, { ...r, attempts: 0, replies: [] });
  }
  const names = await listClientNames([...groups.keys()].filter((k): k is number => k !== null));
  return ok(
    [...groups.entries()]
      .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a - b))
      .map(([clientId, messages]) => ({ clientId, clientName: clientId === null ? null : (names.get(clientId) ?? null), messages })),
  );
}

// ---------------------------------------------------------------- templates

/** Starter templates staff can begin a message from (the text still holds its {{placeholders}}). */
export async function listMessageTemplates(): Promise<Array<{ key: string; subject: string; body: string }>> {
  return (await listTemplates())
    .filter((tpl) => tpl.id !== "commitment-confirmation")
    .map((tpl) => ({ key: tpl.id, subject: tpl.subject, body: tpl.body }));
}

// ---------------------------------------------------------------- replies (inbound)

type Receiver = (emailId: string) => Promise<ReceivedEmail>;
let receiver: Receiver = getReceivedEmail;

/** Tests only: replace the fetch of a received email. `null` restores the real one. */
export function useReceiverForTests(next: Receiver | null): void {
  receiver = next ?? getReceivedEmail;
}

export type UnmatchedRow = UnmatchedEmail;

export async function listUnmatched(): Promise<Result<UnmatchedRow[]>> {
  return ok(await listUnmatchedEmails());
}

/**
 * Puts a received email into an Owner's conversation and stops automated email to them (rule 10). Shared by a
 * matched reply and by staff attaching an unmatched one. The message is null when the email already had one.
 * The caller must run `reevaluateOwner` once this transaction has committed.
 */
async function placeInbound(
  tx: Tx,
  input: {
    ownerId: number;
    providerEmailId: string;
    source: "reply" | "unmatched_attach";
    receivedAt: Date;
    inReplyToMessageId: number | null;
    via: string;
    t: Date;
  },
): Promise<Result<{ ownerId: number; messageId: number | null }>> {
  let owner = await lockOwner(tx, input.ownerId);
  if (!owner) return fail("owner_not_found", `Owner ${input.ownerId} does not exist`);
  let inReplyTo = input.inReplyToMessageId;
  // A reply to someone who has since been merged belongs to the person they were merged into.
  for (let hops = 0; owner.mergedIntoOwnerId !== null && hops < 5; hops++) {
    if (input.source === "unmatched_attach") return fail("owner_merged", "This owner was merged into another; choose that one.");
    owner = await lockOwner(tx, owner.mergedIntoOwnerId);
    if (!owner) return fail("owner_not_found", "The merged owner does not exist");
    inReplyTo = null;
  }
  if (owner.id !== input.ownerId) inReplyTo = null;
  const messageId = await insertInboundMessage(tx, {
    ownerId: owner.id, providerEmailId: input.providerEmailId, source: input.source, receivedAt: input.receivedAt,
    inReplyToMessageId: inReplyTo, at: input.t,
  });
  if (messageId === null) return ok({ ownerId: owner.id, messageId: null });
  await markOwnerStoppedByReply(tx, owner.id, messageId, input.t);
  await appendTimeline({
    tx, ownerId: owner.id, type: input.source === "reply" ? "message.received" : "message.attached", at: input.t,
    refs: { messageId }, payload: { providerEmailId: input.providerEmailId, via: input.via },
  });
  return ok({ ownerId: owner.id, messageId });
}

const providerIdOf = (rfcId: string): string => rfcId.split("@")[0];

/**
 * A webhook for a received email. The email is fetched first (outside any transaction); then one transaction stores
 * it once, matches it, and, if it belongs to an Owner, adds it to their conversation and stops automated email.
 * Delivering the same webhook again completes whatever the first one left undone and adds nothing twice.
 */
export async function recordInbound(input: {
  event: { type?: string; data?: { email_id?: string } };
  svixId: string;
}): Promise<Result<{ providerEmailId: string; matched: boolean; ownerId?: number }>> {
  const emailId = input.event.data?.email_id;
  if (input.event.type !== "email.received" || typeof emailId !== "string" || emailId === "") {
    return fail("not_a_received_email", "The event is not an email.received event with an email id.");
  }
  let email: ReceivedEmail;
  try {
    email = await receiver(emailId);
  } catch (error) {
    const retryable = error instanceof EmailProviderError ? error.retryable : true;
    await log("warn", "inbound.fetch_failed", { providerEmailId: emailId, retryable });
    return fail("fetch_failed", "The received email could not be fetched.", { retryable });
  }
  const t = await now();
  const result = await inTx(async (tx) => {
    const to = email.to ?? [];
    const headers = email.headers ?? {};
    const tokens = replyTokens(to);
    const rfcIds = inReplyToIds(headers);
    const sender = bareAddress(email.from);
    const byToken = await findOutboundByReplyTokens(tx, tokens);
    const byProvider = await findOutboundByProviderIds(tx, rfcIds.map(providerIdOf));
    const senderOwners = await findOwnerIdsByEmail(tx, sender);
    const match = matchInbound(
      { from: email.from, to, headers },
      {
        byReplyToken: (token) => byToken.get(token) ?? null,
        byRfcMessageId: (id) => byProvider.get(providerIdOf(id)) ?? null,
        ownerIdsByEmail: () => senderOwners,
      },
    );
    const provided = Date.parse(email.receivedAt);
    await insertInboundEmail(tx, {
      providerEmailId: emailId, svixId: input.svixId, fromAddress: sender, toAddresses: to, subject: email.subject ?? null,
      textBody: email.text, htmlBody: email.html, headers, rfcMessageId: email.messageId, receivedAt: t,
      providerReceivedAt: Number.isNaN(provided) ? null : new Date(provided),
      matchResult: match.matched ? "matched" : "unmatched", unmatchedReason: match.matched ? null : match.reason,
    });
    // Whatever an earlier delivery stored decides; the email is never matched differently later.
    const stored = await getStoredInbound(tx, emailId);
    if (!stored) return fail("inbound_missing", "The received email could not be stored.");
    if (stored.matchResult === "unmatched") return ok({ providerEmailId: emailId, matched: false as boolean, ownerId: undefined as number | undefined });
    if (!match.matched) {
      await log("warn", "inbound.match_lost", { providerEmailId: emailId });
      return ok({ providerEmailId: emailId, matched: false as boolean, ownerId: undefined as number | undefined });
    }
    const placed = await placeInbound(tx, {
      ownerId: match.ownerId, providerEmailId: emailId, source: "reply", receivedAt: stored.receivedAt,
      inReplyToMessageId: match.inReplyToMessageId, via: match.via, t,
    });
    if (!placed.ok) return placed;
    return ok({ providerEmailId: emailId, matched: true as boolean, ownerId: placed.value.ownerId as number | undefined });
  });
  // After the commit, and also on a repeated delivery: it finishes the hold if the first one stopped short.
  if (result.ok && result.value.ownerId !== undefined) await reevaluateOwner({ ownerId: result.value.ownerId });
  return result;
}

/** Staff place a reply the automatic match could not: it joins the owner's conversation and stops automated email, like a matched reply. */
export async function attachUnmatched(input: { providerEmailId: string; ownerId: number }): Promise<Result<{ messageId: number }>> {
  const t = await now();
  const result = await inTx(async (tx) => {
    const stored = await getStoredInbound(tx, input.providerEmailId);
    if (!stored) return fail("email_not_found", "This reply no longer exists.");
    const placed = await placeInbound(tx, {
      ownerId: input.ownerId, providerEmailId: input.providerEmailId, source: "unmatched_attach",
      receivedAt: stored.receivedAt, inReplyToMessageId: null, via: "staff", t,
    });
    if (!placed.ok) return placed;
    if (placed.value.messageId === null) return fail("already_attached", "This reply was already attached to an owner.");
    return ok({ messageId: placed.value.messageId });
  });
  if (result.ok) await reevaluateOwner({ ownerId: input.ownerId });
  return result;
}

// ---------------------------------------------------------------- commitment confirmation

export type ConfirmationResult = { perOwner: Array<{ ownerId: number; messageId?: number; skipReason?: BlockedReason }> };

/**
 * Rule 16: each owner of the covered Units gets the commitment-confirmation email. It is a staff-triggered email,
 * so it ignores the sending window and takes no automated-email slot. Rule 5 still applies: an owner who cannot be
 * emailed gets no message, and their timeline says why. Asking again sends nothing new (same key per owner).
 */
export async function sendCommitmentConfirmation(input: { commitmentId: number; t: Date }): Promise<Result<ConfirmationResult>> {
  const { t } = input;
  const commitment = await getCommitment(input.commitmentId);
  if (!commitment) return fail("commitment_not_found", `Commitment ${input.commitmentId} does not exist`);
  const template = await loadTemplate("commitment-confirmation");
  if (!template) return fail("template_not_found", "There is no commitment-confirmation template.");
  const instalments = (await listInstalments(null, commitment.id)).map((i) => ({ dueDate: i.dueDate, amountCents: i.amountCents }));
  const receivableIds = (await listCoveredReceivables([commitment.id])).map((c) => c.receivableId);

  // The owner who recorded it, and whoever holds the same Units with them.
  const coOwners = await listCoOwners(await unitIdsOfCommitment(commitment.id));
  const ids = [...new Set([commitment.ownerId, ...coOwners.map((c) => c.ownerId)])];
  const records: OwnerRecord[] = [];
  for (const id of ids) {
    const record = await getOwnerRecord(id);
    if (record) records.push(record);
  }
  const verdicts = recipientsForUnit(records.map((r) => ({ ownerId: r.id, ...eligibilityOf(r) })), "confirmation");

  const perOwner: ConfirmationResult["perOwner"] = [];
  for (const skipped of verdicts.skipped) {
    await inTx(async (tx) => {
      await appendTimeline({
        tx, ownerId: skipped.ownerId, type: "commitment.confirmation_skipped", at: t, refs: { commitmentId: commitment.id },
        summary: REASON_TEXT[skipped.reason], payload: { reason: skipped.reason },
      });
      return ok(null);
    });
    perOwner.push({ ownerId: skipped.ownerId, skipReason: skipped.reason });
  }

  for (const { ownerId } of verdicts.recipients) {
    const owner = records.find((r) => r.id === ownerId)!;
    const values = await templateValuesFor(owner, commitment.clientId, irishDate(t), { instalments, receivableIds });
    if (!values.ok) {
      await log("warn", "commitment.confirmation_not_sent", { commitmentId: commitment.id, ownerId, code: values.code });
      continue;
    }
    const rendered = render(template, values.value);
    if (!rendered.ok) {
      await log("warn", "commitment.confirmation_not_sent", { commitmentId: commitment.id, ownerId, code: "missing_values" });
      continue;
    }
    const key = `confirm:${commitment.id}:${ownerId}`;
    const created = await inTx<{ messageId: number | null }>(async (tx) => {
      const locked = await lockOwner(tx, ownerId);
      if (!locked) return fail("owner_not_found", `Owner ${ownerId} does not exist`);
      const again = canEmail(eligibilityOf(locked), "confirmation");
      if (!again.ok || locked.email === null) return blockedFailure(ownerId, again.ok ? "no_usable_email" : again.reason);
      const messageId = await insertOutbound(tx, {
        ownerId, clientId: commitment.clientId, source: "commitment_confirmation", templateKey: "commitment-confirmation",
        sendGroupId: null, subject: rendered.subject, bodyText: rendered.body, toAddress: locked.email,
        replyToken: randomBytes(16).toString("hex"), idempotencyKey: key, commitmentId: commitment.id, at: t,
      });
      return ok({ messageId });
    });
    if (!created.ok) {
      // The owner became unreachable between the check and the send: same as skipped.
      const reason = (Object.keys(REASON_TEXT) as BlockedReason[]).find((r) => created.code === `owner_${r}`);
      if (reason) {
        await inTx(async (tx) => {
          await appendTimeline({
            tx, ownerId, type: "commitment.confirmation_skipped", at: t, refs: { commitmentId: commitment.id },
            summary: REASON_TEXT[reason], payload: { reason },
          });
          return ok(null);
        });
        perOwner.push({ ownerId, skipReason: reason });
      }
      continue;
    }
    if (created.value.messageId === null) {
      const first = await findLiveByIdempotencyKey(key);
      perOwner.push({ ownerId, messageId: first?.id });
      continue;
    }
    await attemptSendAt(created.value.messageId, t);
    perOwner.push({ ownerId, messageId: created.value.messageId });
  }
  return ok({ perOwner });
}
