"use client";

import { useActionState, type ReactNode } from "react";

import type { OwnerActionState } from "@/app/owners/[ownerId]/actions";

// A form around a server action; shows its refusal (or confirmation) beside the buttons.
export function OwnerActionForm({
  action, children, confirm, className,
}: {
  action: (prev: OwnerActionState, formData: FormData) => Promise<OwnerActionState>;
  children: ReactNode;
  confirm?: string;
  className?: string;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  return (
    <form
      action={formAction}
      className={className}
      aria-busy={pending}
      onSubmit={(event) => {
        if (confirm && !window.confirm(confirm)) event.preventDefault();
      }}
    >
      {children}
      {state?.error && <p role="alert" className="mt-2 w-full text-sm text-destructive">{state.error}</p>}
      {state?.notice && <p role="status" className="mt-2 w-full text-sm text-muted-foreground">{state.notice}</p>}
    </form>
  );
}
