"use client";

import { useActionState, useEffect, useState, useTransition } from "react";

import type { OwnerActionState, PreviewState } from "@/app/owners/[ownerId]/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type Template = { key: string; subject: string; body: string };

const BLOCKED_TEXT: Record<string, string> = {
  dnc: "do not contact",
  no_usable_email: "no usable email",
  merged: "merged into another owner",
  paused: "automation paused",
  stopped_by_reply: "replied",
};

const selectClass = "h-8 rounded-lg border border-input bg-transparent px-2 text-sm";

export function SendForm({
  clients, templates, send, preview,
}: {
  clients: Array<{ id: number; name: string }>;
  templates: Template[];
  send: (prev: OwnerActionState, formData: FormData) => Promise<OwnerActionState>;
  preview: (clientId: number, draft: { templateKey?: string; subject?: string; body?: string }) => Promise<PreviewState>;
}) {
  const [clientId, setClientId] = useState(clients[0]?.id ?? 0);
  const [templateKey, setTemplateKey] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [shown, setShown] = useState<PreviewState | null>(null);
  const [sendGroupId, setSendGroupId] = useState(() => crypto.randomUUID());
  const [previewing, startPreview] = useTransition();
  const [state, formAction, sending] = useActionState(
    async (prev: OwnerActionState, formData: FormData) => {
      const next = await send(prev, formData);
      // A finished send starts a new group; a refusal keeps the same one so a retry cannot double up.
      if (next?.notice) {
        setSubject(""); setBody(""); setTemplateKey(""); setShown(null);
        setSendGroupId(crypto.randomUUID());
      }
      return next;
    },
    null,
  );
  useEffect(() => setShown(null), [clientId, subject, body]);

  if (clients.length === 0) return <p className="text-sm text-muted-foreground">This owner holds no current unit, so there is nothing to write about.</p>;

  const previewed = shown !== null && "recipients" in shown;
  // UI only: the server still refuses blocked recipients (rule 5); this just keeps the button honest.
  const noneSendable = previewed && !shown.recipients.some((r) => r.email);
  const ready = previewed && !noneSendable;
  return (
    <form action={formAction} className="flex flex-col gap-3" aria-busy={sending}>
      <input type="hidden" name="sendGroupId" value={sendGroupId} />
      <input type="hidden" name="templateKey" value={templateKey} />
      <input type="hidden" name="subject" value={subject} />
      <input type="hidden" name="body" value={body} />
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-sm">About
          <select name="clientId" className={`${selectClass} ml-2`} value={clientId} onChange={(e) => setClientId(Number.parseInt(e.target.value, 10))}>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="text-sm">Template
          <select
            className={`${selectClass} ml-2`} value={templateKey}
            onChange={(e) => {
              const picked = templates.find((t) => t.key === e.target.value);
              setSubject(picked?.subject ?? ""); setBody(picked?.body ?? "");
              setTemplateKey(picked?.key ?? "");
            }}
          >
            <option value="">Write my own</option>
            {templates.map((t) => <option key={t.key} value={t.key}>{t.key}</option>)}
          </select>
        </label>
      </div>
      <Input
        placeholder="Subject" aria-label="Subject" value={subject}
        onChange={(e) => { setSubject(e.target.value); setTemplateKey(""); }}
      />
      <Textarea
        placeholder="Message (placeholders like {{owner_first_name}} are filled in for each recipient)" aria-label="Message" rows={6} value={body}
        onChange={(e) => { setBody(e.target.value); setTemplateKey(""); }}
      />
      <div className="flex items-center gap-2">
        <Button
          type="button" variant="outline" disabled={previewing || subject.trim() === "" || body.trim() === ""}
          onClick={() => startPreview(async () => setShown(await preview(clientId, { templateKey: templateKey || undefined, subject, body })))}
        >
          Preview
        </Button>
        <Button type="submit" disabled={!ready || sending} aria-describedby={noneSendable ? "send-blocked-reason" : undefined}>
          {sending ? "Sending..." : "Send"}
        </Button>
        {noneSendable && (
          <span id="send-blocked-reason" className="text-sm text-muted-foreground">
            Cannot send: {shown.recipients.map((r) => `${r.name} (${BLOCKED_TEXT[r.blockedReason ?? ""] ?? r.blockedReason ?? "cannot be emailed"})`).join(", ")}
          </span>
        )}
      </div>
      {shown && "error" in shown && <p role="alert" className="text-sm text-destructive">{shown.error}</p>}
      {shown && "recipients" in shown && (
        <div className="rounded-lg border p-3 text-sm">
          <p className="mb-1 font-medium">Recipients (one email each, in their own conversation)</p>
          <ul className="mb-2 flex flex-col gap-1">
            {shown.recipients.map((r) => (
              <li key={r.ownerId}>
                {r.email ? (
                  <label className="flex items-center gap-2">
                    <input type="checkbox" name="recipient" value={r.ownerId} defaultChecked /> {r.name} &lt;{r.email}&gt;
                  </label>
                ) : (
                  <span className="text-destructive">{r.name}: cannot be emailed ({BLOCKED_TEXT[r.blockedReason ?? ""] ?? r.blockedReason})</span>
                )}
              </li>
            ))}
          </ul>
          <p className="font-medium">{shown.rendered.subject}</p>
          <pre className="whitespace-pre-wrap font-sans text-muted-foreground">{shown.rendered.body}</pre>
        </div>
      )}
      {state?.error && <p role="alert" className="text-sm text-destructive">{state.error}</p>}
      {state?.notice && <p role="status" className="text-sm text-muted-foreground">{state.notice}</p>}
    </form>
  );
}
