"use client";

import { useState, useTransition } from "react";

import { enrollAction, previewEnrollAction } from "@/app/automations/[automationId]/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { BlockedOwner, OwnerRef, SkippedOwner } from "@/services/automation";

export type JoinClient = { id: number; name: string; owners: Array<{ id: number; name: string; units: string }> };
type Plan = { willJoin: OwnerRef[]; skipped: SkippedOwner[]; coOwnersAdded: OwnerRef[]; blocked: BlockedOwner[] };

/** "Add owners": pick a Client and owners, see who would be held back or skipped, then confirm. */
export function JoinDialog({ automationId, clients }: { automationId: number; clients: JoinClient[] }) {
  const [open, setOpen] = useState(false);
  const [clientId, setClientId] = useState<number | null>(clients[0]?.id ?? null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [includeCo, setIncludeCo] = useState(true);
  const [search, setSearch] = useState("");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [message, setMessage] = useState<{ error?: string; notice?: string } | null>(null);
  const [pending, start] = useTransition();

  const client = clients.find((c) => c.id === clientId) ?? null;
  const term = search.trim().toLowerCase();
  const shown = (client?.owners ?? []).filter((o) => term === "" || `${o.name} ${o.units}`.toLowerCase().includes(term));
  const ids = [...picked];

  const changed = () => { setPlan(null); setMessage(null); };
  const toggle = (id: number) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
    changed();
  };

  const check = () => {
    if (clientId === null) return;
    start(async () => {
      const r = await previewEnrollAction(automationId, clientId, ids, includeCo);
      if (r.ok) { setPlan(r.value); setMessage(null); } else setMessage({ error: r.message });
    });
  };
  const confirm = () => {
    if (clientId === null) return;
    start(async () => {
      const r = await enrollAction(automationId, clientId, ids, includeCo);
      if (!r.ok) { setMessage({ error: r.message }); return; }
      setPicked(new Set());
      setPlan(null);
      setMessage({
        notice: `${r.value.enrolled.length} added${r.value.held ? `, ${r.value.held} of them held` : ""}${r.value.skipped.length ? `, ${r.value.skipped.length} skipped` : ""}.`,
      });
    });
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button size="sm">Add owners</Button></DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Add owners to this automation</DialogTitle>
          <DialogDescription>Pick a client and the owners to start. Nothing is sent until the first Send step.</DialogDescription>
        </DialogHeader>
        <label className="text-sm">Client
          <select
            value={clientId ?? ""} className="ml-2 h-8 rounded-lg border border-input bg-transparent px-2 text-sm"
            onChange={(e) => { setClientId(Number.parseInt(e.target.value, 10)); setPicked(new Set()); changed(); }}
          >
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <Input placeholder="Search owners" value={search} onChange={(e) => setSearch(e.target.value)} />
        <ul className="max-h-48 overflow-y-auto rounded-md border p-2 text-sm">
          {shown.length === 0 && <li className="text-muted-foreground">No owners at this client.</li>}
          {shown.map((o) => (
            <li key={o.id}>
              <label className="flex items-center gap-2 py-0.5">
                <input type="checkbox" checked={picked.has(o.id)} onChange={() => toggle(o.id)} />
                {o.name} <span className="text-muted-foreground">{o.units}</span>
              </label>
            </li>
          ))}
        </ul>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={includeCo} onChange={(e) => { setIncludeCo(e.target.checked); changed(); }} />
          Also add co-owners of the same units
        </label>

        {plan && (
          <div className="flex flex-col gap-2 text-sm">
            <p className="font-medium">Will join ({plan.willJoin.length})</p>
            <ul className="list-disc pl-5">
              {plan.willJoin.map((o) => (
                <li key={o.ownerId}>{o.name}{plan.coOwnersAdded.some((c) => c.ownerId === o.ownerId) ? " (co-owner, added with the others)" : ""}</li>
              ))}
            </ul>
            {plan.blocked.length > 0 && (
              <>
                <p className="font-medium">These owners will be held at the Send step</p>
                <ul className="list-disc pl-5">{plan.blocked.map((b) => <li key={b.ownerId}>{b.name}: {b.reason}</li>)}</ul>
              </>
            )}
            {plan.skipped.length > 0 && (
              <>
                <p className="font-medium">Skipped</p>
                <ul className="list-disc pl-5">{plan.skipped.map((s) => <li key={s.ownerId}>{s.name ?? `Owner ${s.ownerId}`}: {s.reason}</li>)}</ul>
              </>
            )}
          </div>
        )}
        {message?.error && <p role="alert" className="text-sm text-destructive">{message.error}</p>}
        {message?.notice && <p role="status" className="text-sm text-muted-foreground">{message.notice}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={pending || ids.length === 0} onClick={check}>Check</Button>
          <Button disabled={pending || !plan || plan.willJoin.length === 0} onClick={confirm}>
            Add {plan ? plan.willJoin.length : ""} owner{plan?.willJoin.length === 1 ? "" : "s"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
