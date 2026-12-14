"use server";

import { revalidatePath } from "next/cache";

import { pauseAutomations, resumeAutomations, setDisputed, setDoNotContact, updateContact } from "@/services/owners";
import { formatCents, parseCents } from "@/domain/money";
import { cancelCommitment, markInstalmentPaid, previewCommitment, recordCommitment, undoInstalmentPaid, type CommitmentRequest } from "@/services/commitment";
import { cancelEnrollment, retryEnrollment, skipFailedStep } from "@/services/automation";
import { previewManualSend, retryFailed, sendManual } from "@/services/messaging";

/** What a form shows after it ran: a refusal, or a short confirmation. */
export type OwnerActionState = { error?: string; notice?: string } | null;

const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};

const refresh = (ownerId: number) => revalidatePath(`/owners/${ownerId}`);

export async function updateContactAction(ownerId: number, _prev: OwnerActionState, formData: FormData): Promise<OwnerActionState> {
  const field = text(formData, "field");
  if (field !== "email" && field !== "phone" && field !== "address") return { error: "Unknown contact field" };
  const value =
    field === "address"
      ? { line1: text(formData, "line1"), line2: text(formData, "line2"), town: text(formData, "town"), county: text(formData, "county"), postcode: text(formData, "postcode") }
      : text(formData, "value");
  const result = await updateContact({ ownerId, field, value });
  if (!result.ok) return { error: result.message };
  refresh(ownerId);
  return { notice: "Saved" };
}

export async function setDisputedAction(ownerId: number, receivableId: number, disputed: boolean, _prev: OwnerActionState, formData: FormData): Promise<OwnerActionState> {
  const result = await setDisputed({ receivableId, disputed, reason: text(formData, "reason") });
  if (!result.ok) return { error: result.message };
  refresh(ownerId);
  return null;
}

export async function setDoNotContactAction(ownerId: number, dnc: boolean, _prev: OwnerActionState, formData: FormData): Promise<OwnerActionState> {
  const result = await setDoNotContact({ ownerId, dnc, reason: text(formData, "reason") });
  if (!result.ok) return { error: result.message };
  refresh(ownerId);
  return null;
}

export async function pauseAutomationsAction(ownerId: number, _prev: OwnerActionState, formData: FormData): Promise<OwnerActionState> {
  const result = await pauseAutomations({ ownerId, reason: text(formData, "reason") });
  if (!result.ok) return { error: result.message };
  refresh(ownerId);
  return null;
}

export async function resumeAutomationsAction(ownerId: number, _prev: OwnerActionState, _formData: FormData): Promise<OwnerActionState> {
  const result = await resumeAutomations({ ownerId });
  if (!result.ok) return { error: result.message };
  refresh(ownerId);
  return null;
}

export type PreviewState =
  | { error: string }
  | {
      recipients: Array<{ ownerId: number; name: string; email?: string; blockedReason?: string }>;
      rendered: { subject: string; body: string };
    };

export async function previewSendAction(
  ownerId: number,
  clientId: number,
  draft: { templateKey?: string; subject?: string; body?: string },
): Promise<PreviewState> {
  const result = await previewManualSend({ ownerId, clientId, ...draft });
  if (!result.ok) return { error: result.message };
  return { recipients: result.value.recipients, rendered: result.value.rendered };
}

export async function sendAction(ownerId: number, _prev: OwnerActionState, formData: FormData): Promise<OwnerActionState> {
  const clientId = Number.parseInt(text(formData, "clientId"), 10);
  if (!Number.isSafeInteger(clientId)) return { error: "Choose a client" };
  const recipientOwnerIds = formData
    .getAll("recipient")
    .map((v) => Number.parseInt(String(v), 10))
    .filter((n) => Number.isSafeInteger(n));
  const templateKey = text(formData, "templateKey");
  // The raw text goes in: each recipient gets their own values filled in.
  const result = await sendManual({
    ownerId, clientId, recipientOwnerIds, templateKey: templateKey === "" ? undefined : templateKey,
    subject: text(formData, "subject"), body: text(formData, "body"), sendGroupId: text(formData, "sendGroupId"),
  });
  if (!result.ok) return { error: result.message };
  refresh(ownerId);
  const failed = result.value.messages.filter((m) => m.status === "failed").length;
  return { notice: failed > 0 ? `Sent to ${result.value.messages.length - failed}; ${failed} failed (see the conversation)` : `Sent to ${result.value.messages.length}` };
}

export async function retryMessageAction(ownerId: number, messageId: number, _prev: OwnerActionState, _formData: FormData): Promise<OwnerActionState> {
  const result = await retryFailed({ messageId });
  if (!result.ok) return { error: result.message };
  refresh(ownerId);
  return null;
}

// ---------------------------------------------------------------- commitments

/** Reads the commitment form: the client, the ticked receivables, and one date and amount per row (blank rows are ignored). */
function commitmentRequest(ownerId: number, formData: FormData): CommitmentRequest | { error: string } {
  const clientId = Number.parseInt(text(formData, "clientId"), 10);
  if (!Number.isSafeInteger(clientId)) return { error: "Choose a client" };
  const receivableIds = formData.getAll("receivable").map((v) => Number.parseInt(String(v), 10)).filter((n) => Number.isSafeInteger(n));
  const kind = text(formData, "kind") === "plan" ? "plan" : "single";
  const dates = formData.getAll("dueDate").map(String);
  const amounts = formData.getAll("amount").map(String);
  const instalments: CommitmentRequest["instalments"] = [];
  for (const [index, date] of dates.entries()) {
    const amount = (amounts[index] ?? "").trim();
    if (date.trim() === "" && amount === "") continue;
    const parsed = parseCents(amount);
    if (!parsed.ok) return { error: `Instalment ${instalments.length + 1}: enter the amount, for example 250.00` };
    instalments.push({ dueDate: date.trim(), amountCents: parsed.cents });
  }
  return { ownerId, clientId, receivableIds, kind, instalments };
}

export async function previewCommitmentAction(ownerId: number, _prev: OwnerActionState, formData: FormData): Promise<OwnerActionState> {
  const request = commitmentRequest(ownerId, formData);
  if ("error" in request) return { error: request.error };
  const result = await previewCommitment(request);
  if (!result.ok) return { error: result.message };
  return { notice: `This plan can be recorded: ${result.value.instalments} instalment${result.value.instalments === 1 ? "" : "s"} totalling ${formatCents(result.value.totalCents)} of ${formatCents(result.value.outstandingCents)} outstanding.` };
}

export async function recordCommitmentAction(ownerId: number, _prev: OwnerActionState, formData: FormData): Promise<OwnerActionState> {
  const request = commitmentRequest(ownerId, formData);
  if ("error" in request) return { error: request.error };
  const result = await recordCommitment(request);
  if (!result.ok) return { error: result.message };
  refresh(ownerId);
  const sent = result.value.confirmation.perOwner.filter((o) => o.messageId !== undefined).length;
  const skipped = result.value.confirmation.perOwner.filter((o) => o.skipReason !== undefined).length;
  return { notice: `Commitment recorded. Confirmation email to ${sent} owner${sent === 1 ? "" : "s"}${skipped > 0 ? `; not sent to ${skipped} (see the timeline)` : ""}.` };
}

export async function markPaidAction(ownerId: number, commitmentId: number, seq: number, _prev: OwnerActionState, _formData: FormData): Promise<OwnerActionState> {
  const result = await markInstalmentPaid({ commitmentId, seq });
  if (!result.ok) return { error: result.message };
  refresh(ownerId);
  return null;
}

export async function undoPaidAction(ownerId: number, commitmentId: number, seq: number, _prev: OwnerActionState, _formData: FormData): Promise<OwnerActionState> {
  const result = await undoInstalmentPaid({ commitmentId, seq });
  if (!result.ok) return { error: result.message };
  refresh(ownerId);
  return null;
}

export async function cancelCommitmentAction(ownerId: number, commitmentId: number, _prev: OwnerActionState, formData: FormData): Promise<OwnerActionState> {
  const result = await cancelCommitment({ commitmentId, reason: text(formData, "reason") });
  if (!result.ok) return { error: result.message };
  refresh(ownerId);
  return null;
}

const enrollmentStep =
  (run: (enrollmentId: number) => Promise<{ ok: boolean; message?: string }>) =>
  async (ownerId: number, enrollmentId: number): Promise<OwnerActionState> => {
    const result = await run(enrollmentId);
    refresh(ownerId);
    return result.ok ? null : { error: result.message ?? "That did not work." };
  };

export async function retryEnrollmentAction(ownerId: number, enrollmentId: number, _prev: OwnerActionState, _formData: FormData): Promise<OwnerActionState> {
  return enrollmentStep((e) => retryEnrollment({ enrollmentId: e }))(ownerId, enrollmentId);
}
export async function skipStepAction(ownerId: number, enrollmentId: number, _prev: OwnerActionState, _formData: FormData): Promise<OwnerActionState> {
  return enrollmentStep((e) => skipFailedStep({ enrollmentId: e }))(ownerId, enrollmentId);
}
export async function cancelEnrollmentAction(ownerId: number, enrollmentId: number, _prev: OwnerActionState, _formData: FormData): Promise<OwnerActionState> {
  return enrollmentStep((e) => cancelEnrollment({ enrollmentId: e }))(ownerId, enrollmentId);
}
