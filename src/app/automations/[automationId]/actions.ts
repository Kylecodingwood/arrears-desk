"use server";

import { revalidatePath } from "next/cache";

import type { CanvasValidation } from "@/domain/canvas";
import type { Result } from "@/lib/result";
import { fail } from "@/lib/result";
import type { OwnerActionState } from "@/app/owners/[ownerId]/actions";
import {
  activateAutomation, cancelEnrollment, copyAsDraft, enrollOwners, parseCanvas, previewEnrollment, previewTemplate, retryEnrollment,
  saveDraft, skipFailedStep, stopAutomation, type BlockedOwner, type OwnerRef, type SkippedOwner,
} from "@/services/automation";

const refresh = (id: number) => {
  revalidatePath(`/automations/${id}`);
  revalidatePath("/automations");
};

export async function saveDraftAction(id: number, name: string, canvasJson: string): Promise<Result<{ validation: CanvasValidation }>> {
  const canvas = parseCanvas(canvasJson);
  if (!canvas) return fail("canvas_malformed", "The canvas could not be read. Reload the page and try again.");
  const result = await saveDraft({ automationId: id, name, canvas });
  if (result.ok) refresh(id);
  return result;
}

export async function activateAction(id: number): Promise<Result<{ validation: CanvasValidation }>> {
  const result = await activateAutomation({ automationId: id });
  refresh(id);
  return result;
}

export async function stopAction(id: number): Promise<Result<{ cancelledEnrollments: number }>> {
  const result = await stopAutomation({ automationId: id });
  refresh(id);
  return result;
}

export async function copyAsDraftAction(id: number, name: string): Promise<Result<{ automationId: number }>> {
  const result = await copyAsDraft({ automationId: id, name });
  if (result.ok) refresh(id);
  return result;
}

export async function previewTemplateAction(
  subject: string,
  body: string,
  ownerId?: number,
): Promise<Result<{ subject: string; body: string; missingVars: string[] }>> {
  return previewTemplate({ subject, body, ownerId });
}

type Plan = { willJoin: OwnerRef[]; skipped: SkippedOwner[]; coOwnersAdded: OwnerRef[]; blocked: BlockedOwner[] };

export async function previewEnrollAction(id: number, clientId: number, ownerIds: number[], includeCoOwners: boolean): Promise<Result<Plan>> {
  return previewEnrollment({ automationId: id, clientId, ownerIds, includeCoOwners });
}

export async function enrollAction(
  id: number, clientId: number, ownerIds: number[], includeCoOwners: boolean,
): Promise<Result<{ enrolled: OwnerRef[]; skipped: SkippedOwner[]; held: number }>> {
  const result = await enrollOwners({ automationId: id, clientId, ownerIds, includeCoOwners });
  refresh(id);
  for (const o of result.ok ? result.value.enrolled : []) revalidatePath(`/owners/${o.ownerId}`);
  revalidatePath("/owners");
  return result;
}

/** Forms on the enrollment list: each runs one service call and shows its refusal beside the button. */
const enrollmentForm =
  (run: (enrollmentId: number) => Promise<Result<null>>) =>
  async (id: number, enrollmentId: number, _prev: OwnerActionState, _formData: FormData): Promise<OwnerActionState> => {
    const result = await run(enrollmentId);
    refresh(id);
    revalidatePath("/owners");
    return result.ok ? null : { error: result.message };
  };

export async function retryEnrollmentAction(id: number, enrollmentId: number, prev: OwnerActionState, formData: FormData): Promise<OwnerActionState> {
  return enrollmentForm((e) => retryEnrollment({ enrollmentId: e }))(id, enrollmentId, prev, formData);
}
export async function skipStepAction(id: number, enrollmentId: number, prev: OwnerActionState, formData: FormData): Promise<OwnerActionState> {
  return enrollmentForm((e) => skipFailedStep({ enrollmentId: e }))(id, enrollmentId, prev, formData);
}
export async function cancelEnrollmentAction(id: number, enrollmentId: number, prev: OwnerActionState, formData: FormData): Promise<OwnerActionState> {
  return enrollmentForm((e) => cancelEnrollment({ enrollmentId: e }))(id, enrollmentId, prev, formData);
}
