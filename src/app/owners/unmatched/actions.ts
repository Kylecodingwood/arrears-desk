"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import type { OwnerActionState } from "@/app/owners/[ownerId]/actions";
import { attachUnmatched } from "@/services/messaging";

export async function attachUnmatchedAction(providerEmailId: string, _prev: OwnerActionState, formData: FormData): Promise<OwnerActionState> {
  const raw = formData.get("ownerId");
  const ownerId = typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number.parseInt(raw.trim(), 10) : NaN;
  if (!Number.isSafeInteger(ownerId)) return { error: "Choose the owner this reply belongs to" };
  const result = await attachUnmatched({ providerEmailId, ownerId });
  if (!result.ok) return { error: result.message };
  revalidatePath("/owners/unmatched");
  redirect(`/owners/${ownerId}`);
}
