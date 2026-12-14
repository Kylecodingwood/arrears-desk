"use server";

import { redirect } from "next/navigation";

import { createDraft } from "@/services/automation";

export type CreateDraftState = { error?: string } | null;

export async function createDraftAction(_prev: CreateDraftState, formData: FormData): Promise<CreateDraftState> {
  const name = formData.get("name");
  const result = await createDraft({ name: typeof name === "string" ? name : "" });
  if (!result.ok) return { error: result.message };
  redirect(`/automations/${result.value.automationId}`);
}
