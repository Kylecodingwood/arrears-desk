"use client";

import { useActionState, type ReactNode } from "react";

import type { ActionState } from "@/app/import/actions";

// A form around a server action that shows the action's refusal next to the buttons.
export function ActionForm({
  action, children, confirm, className,
}: {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  children: ReactNode;
  /** Ask before submitting (destructive or final steps). */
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
      {state?.error && <p role="alert" className="mt-2 text-sm text-destructive">{state.error}</p>}
    </form>
  );
}
