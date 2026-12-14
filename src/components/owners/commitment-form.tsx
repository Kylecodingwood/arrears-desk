"use client";

import { useActionState, useState } from "react";

import type { OwnerActionState } from "@/app/owners/[ownerId]/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatCents } from "@/domain/money";
import { formatDay } from "./format";

export type CommitmentChoice = {
  clientId: number;
  clientName: string;
  /** Receivables that can be covered: owed, not disputed, not already covered. */
  receivables: Array<{ id: number; label: string; outstandingCents: number; dueDate: string }>;
};

const selectClass = "h-8 rounded-lg border border-input bg-transparent px-2 text-sm";
const MAX_ROWS = 12;

export function CommitmentForm({
  choices, record, preview,
}: {
  choices: CommitmentChoice[];
  record: (prev: OwnerActionState, formData: FormData) => Promise<OwnerActionState>;
  preview: (prev: OwnerActionState, formData: FormData) => Promise<OwnerActionState>;
}) {
  const [clientId, setClientId] = useState(choices[0]?.clientId ?? 0);
  const [kind, setKind] = useState<"single" | "plan">("single");
  const [rows, setRows] = useState(2);
  const [recordState, recordAction, recording] = useActionState(record, null);
  const [previewState, previewAction, previewing] = useActionState(preview, null);

  if (choices.length === 0) return <p className="text-sm text-muted-foreground">This owner holds no current unit, so there is nothing to commit to.</p>;
  const choice = choices.find((c) => c.clientId === clientId) ?? choices[0];
  const shownRows = kind === "single" ? 1 : rows;
  const state = recordState ?? previewState;

  return (
    <form action={recordAction} className="flex flex-col gap-3" aria-busy={recording || previewing}>
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-sm">Client{" "}
          <select name="clientId" className={selectClass} value={choice.clientId} onChange={(e) => setClientId(Number.parseInt(e.target.value, 10))}>
            {choices.map((c) => <option key={c.clientId} value={c.clientId}>{c.clientName}</option>)}
          </select>
        </label>
        <label className="text-sm">Form{" "}
          <select name="kind" className={selectClass} value={kind} onChange={(e) => setKind(e.target.value === "plan" ? "plan" : "single")}>
            <option value="single">One payment</option>
            <option value="plan">Payment plan (2 to 12 instalments)</option>
          </select>
        </label>
      </div>
      <fieldset key={choice.clientId} className="flex flex-col gap-1">
        <legend className="mb-1 text-sm font-medium">Receivables it covers</legend>
        {choice.receivables.length === 0 && <p className="text-sm text-muted-foreground">Nothing here can be covered right now.</p>}
        {choice.receivables.map((r) => (
          <label key={r.id} className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="receivable" value={r.id} />
            {r.label}: {formatCents(r.outstandingCents)} outstanding, due {formatDay(r.dueDate)}
          </label>
        ))}
      </fieldset>
      <div className="flex flex-col gap-2">
        {Array.from({ length: shownRows }, (_, i) => (
          <div key={`${kind}-${i}`} className="flex flex-wrap items-center gap-2">
            <span className="w-24 text-sm">{kind === "single" ? "Payment" : `Instalment ${i + 1}`}</span>
            <Input type="date" name="dueDate" aria-label={`Date ${i + 1}`} className="w-40" />
            <Input name="amount" inputMode="decimal" placeholder="Amount, e.g. 250.00" aria-label={`Amount ${i + 1}`} className="w-48" />
          </div>
        ))}
        {kind === "plan" && rows < MAX_ROWS && (
          <div><Button type="button" size="sm" variant="outline" onClick={() => setRows(rows + 1)}>Add instalment</Button></div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" formAction={previewAction} variant="outline" size="sm" disabled={previewing || recording}>Check plan</Button>
        <Button type="submit" size="sm" disabled={recording || previewing}>Record commitment</Button>
      </div>
      {state?.error && <p role="alert" className="text-sm text-destructive">{state.error}</p>}
      {state?.notice && <p role="status" className="text-sm text-muted-foreground">{state.notice}</p>}
    </form>
  );
}
