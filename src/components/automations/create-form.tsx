"use client";

import { useActionState } from "react";

import { createDraftAction } from "@/app/automations/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function CreateDraftForm() {
  const [state, action, pending] = useActionState(createDraftAction, null);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <Input name="name" placeholder="New automation name" className="w-72" required />
      <Button type="submit" disabled={pending}>Create draft</Button>
      {state?.error && <p role="alert" className="text-sm text-destructive">{state.error}</p>}
    </form>
  );
}
