"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import type { ColumnMapping, DecisionKind, FieldName } from "@/domain/reconcile";
import type { DateFormat } from "@/domain/parse";
import {
  cancelBatch, commitBatch, decideMergeSuggestion, previewBatch, saveDecision, saveMapping, uploadBatch,
  type MergeDecision,
} from "@/services/import";

export type ActionState = { error?: string } | null;

const MAX_FILE_BYTES = 10 * 1024 * 1024;

export async function uploadAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose a CSV file to upload" };
  if (file.size > MAX_FILE_BYTES) return { error: "The file is larger than 10 MB" };
  const content = new TextDecoder("utf-8", { fatal: false }).decode(await file.arrayBuffer()).replace(/^﻿/, "");
  const result = await uploadBatch({ fileName: file.name, content });
  if (!result.ok) return { error: result.message };
  revalidatePath("/import");
  redirect(`/import/${result.value.batchId}/mapping`);
}

const FIELDS: readonly FieldName[] = [
  "client", "development", "block", "unitRef", "owner1", "owner2", "email", "phone", "address1", "address2",
  "town", "county", "postcode", "demandRef", "demandType", "period", "amount", "paid", "dueDate", "notes",
];

export async function saveMappingAction(batchId: number, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const mapping: ColumnMapping = {};
  for (const field of FIELDS) {
    const raw = formData.get(`map_${field}`);
    if (typeof raw === "string" && /^\d+$/.test(raw)) mapping[field] = Number.parseInt(raw, 10);
  }
  const rawFormat = formData.get("dateFormat");
  const dateFormat: DateFormat | null = rawFormat === "DD/MM" || rawFormat === "MM/DD" ? rawFormat : null;
  const saved = await saveMapping({ batchId, mapping, dateFormat });
  if (!saved.ok) return { error: saved.message };
  const previewed = await previewBatch({ batchId });
  if (!previewed.ok) return { error: previewed.message };
  revalidatePath(`/import/${batchId}/preview`);
  redirect(`/import/${batchId}/preview`);
}

export async function saveDecisionAction(
  batchId: number, kind: DecisionKind, subjectKey: string, _prev: ActionState, formData: FormData,
): Promise<ActionState> {
  const raw = formData.get("choice");
  if (typeof raw !== "string") return { error: "Choose an answer" };
  let choice: unknown;
  try {
    choice = JSON.parse(raw);
  } catch {
    return { error: "Choose an answer" };
  }
  const result = await saveDecision({ batchId, kind, subjectKey, choice });
  if (!result.ok) return { error: result.message };
  // The saved answer makes the stored preview stale; compute it again so the page and the commit agree.
  const previewed = await previewBatch({ batchId });
  if (!previewed.ok) return { error: previewed.message };
  revalidatePath(`/import/${batchId}/preview`);
  return null;
}

export async function decideMergeAction(
  batchId: number, nameKey: string, _prev: ActionState, formData: FormData,
): Promise<ActionState> {
  const decision = formData.get("decision");
  if (decision !== "merge" && decision !== "distinct" && decision !== "pending") return { error: "Choose an answer" };
  const result = await decideMergeSuggestion({ batchId, nameKey, decision: decision as MergeDecision });
  if (!result.ok) return { error: result.message };
  const previewed = await previewBatch({ batchId });
  if (!previewed.ok) return { error: previewed.message };
  revalidatePath(`/import/${batchId}/preview`);
  return null;
}

export async function commitAction(batchId: number, _prev: ActionState, _formData: FormData): Promise<ActionState> {
  const result = await commitBatch({ batchId });
  if (!result.ok) return { error: result.message };
  revalidatePath("/import");
  revalidatePath(`/import/${batchId}`);
  redirect(`/import/${batchId}`);
}

export async function cancelAction(batchId: number, _prev: ActionState, _formData: FormData): Promise<ActionState> {
  const result = await cancelBatch({ batchId });
  if (!result.ok) return { error: result.message };
  revalidatePath("/import");
  redirect("/import");
}
