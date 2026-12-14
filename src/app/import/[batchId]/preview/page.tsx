import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";

import { ActionForm } from "@/app/import/action-form";
import { cancelAction, commitAction, decideMergeAction, saveDecisionAction } from "@/app/import/actions";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { MergeBlocker } from "@/domain/merge";
import { formatCents } from "@/domain/money";
import { skipReasonText } from "@/domain/reconcile";
import { listBatches, previewBatch } from "@/services/import";

import { DecisionEvidence } from "./decision-evidence";
import { choicesFor } from "./decision-text";

export const dynamic = "force-dynamic";

const show = (v: unknown): string => (v === null || v === undefined || v === "" ? "(empty)" : typeof v === "string" ? v : JSON.stringify(v));

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <Card>
      <CardHeader><CardTitle>{title}{count !== undefined ? ` (${count})` : ""}</CardTitle></CardHeader>
      <CardContent className="text-sm">{children}</CardContent>
    </Card>
  );
}

function blockerText(b: MergeBlocker): string {
  if (b.code === "same_unit") return "Both are current owners of the same unit";
  return `The person to be merged already has ${b.sources.join(", ")}`;
}

function sameChoice(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

const DECISION_TITLE: Record<string, string> = {
  unit_owner_conflict: "Who owns this unit?",
  contact_conflict: "Which contact detail is right?",
  missing_unit: "Unit missing from the new file",
};

export default async function Page({ params }: { params: Promise<{ batchId: string }> }) {
  const raw = (await params).batchId;
  if (!/^\d+$/.test(raw)) notFound();
  const batchId = Number.parseInt(raw, 10);

  const all = await listBatches();
  if (!all.ok) throw new Error(all.message);
  const batch = all.value.find((b) => b.id === batchId);
  if (!batch) notFound();
  if (batch.status === "committed") redirect(`/import/${batchId}`);
  if (batch.status === "cancelled") redirect("/import");
  if (batch.status === "uploaded") redirect(`/import/${batchId}/mapping`);

  // Showing the page recomputes the preview, so what staff see is what Confirm will check against.
  const result = await previewBatch({ batchId });
  if (!result.ok) throw new Error(result.message);
  const p = result.value;
  const skipped = p.rows.filter((r) => r.outcome === "skipped");
  const decisions = p.decisionsRequired;

  return (
    <>
      <PageHeader title="Preview import" description="Nothing is saved until you confirm" />
      <div className="flex flex-1 flex-col gap-6 p-6">
        <Card>
          <CardHeader><CardTitle>Summary</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap gap-4 text-sm">
            <span><b>{p.counts.create}</b> new</span>
            <span><b>{p.counts.update}</b> updated</span>
            <span><b>{p.counts.unchanged}</b> no change</span>
            <span><b>{p.counts.deduplicated}</b> duplicates in file</span>
            <span><b>{p.counts.skipped}</b> skipped</span>
            <span><b>{p.newClients.length}</b> new clients</span>
            {p.undecided > 0 && <Badge variant="destructive">{p.undecided} decision(s) needed</Badge>}
          </CardContent>
        </Card>

        {p.newClients.length > 0 && <Section title="New clients" count={p.newClients.length}>{p.newClients.join(", ")}</Section>}

        {decisions.length > 0 && (
          <Section title="Decisions" count={decisions.length}>
            <div className="flex flex-col gap-4">
              {decisions.map((item) => (
                <div key={`${item.kind}|${item.subjectKey}`} className="flex flex-col gap-2 rounded-lg border p-3">
                  <div className="font-medium">
                    {DECISION_TITLE[item.kind]} <span className="font-normal text-muted-foreground">{item.subject}</span>
                    {item.required && item.choice === null && <Badge className="ml-2" variant="destructive">needed</Badge>}
                    {item.inferred && <Badge className="ml-2" variant="secondary">suggested from existing data</Badge>}
                  </div>
                  <DecisionEvidence item={item} />
                  <div className="flex flex-wrap items-start gap-3">
                    {choicesFor(item).map((c) => (
                      <ActionForm
                        key={JSON.stringify(c.value)}
                        action={saveDecisionAction.bind(null, batchId, item.kind, item.subjectKey)}
                        className="flex max-w-xs flex-col items-start gap-1"
                      >
                        <input type="hidden" name="choice" value={JSON.stringify(c.value)} />
                        <Button type="submit" size="sm" variant={sameChoice(item.choice, c.value) ? "default" : "outline"}>{c.label}</Button>
                        <p className="text-xs text-muted-foreground">{c.effect}</p>
                      </ActionForm>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </Section>
        )}

        {p.mergeSuggestions.length > 0 && (
          <Section title="Possible duplicate owners" count={p.mergeSuggestions.length}>
            <p className="mb-3 text-muted-foreground">
              Same name on different units. A shared email, phone or address is only evidence; staff decide. Decided groups leave this list.
            </p>
            <div className="flex flex-col gap-4">
              {p.mergeSuggestions.map((g) => {
                const blockers = g.suggestions.flatMap((s) => s.blockers);
                return (
                  <div key={g.nameKey} className="flex flex-col gap-2 rounded-lg border p-3">
                    <div className="font-medium">{g.suggestions[0].personA.name} ({g.anchors.length} unit entries)</div>
                    <ul className="list-disc pl-5">
                      {g.suggestions.map((s) => (
                        <li key={`${s.anchorA}|${s.anchorB}`}>
                          {s.personA.clientName} {s.personA.unitRef} and {s.personB.clientName} {s.personB.unitRef} — email {s.evidence.email}, phone {s.evidence.phone}, address {s.evidence.address}
                        </li>
                      ))}
                    </ul>
                    {blockers.length > 0 && (
                      <p className="text-destructive">Cannot be merged yet: {[...new Set(blockers.map(blockerText))].join("; ")}</p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {blockers.length === 0 && (
                        <ActionForm action={decideMergeAction.bind(null, batchId, g.nameKey)} confirm="Merge these owners? This cannot be undone.">
                          <input type="hidden" name="decision" value="merge" />
                          <Button type="submit" size="sm">Same person: merge</Button>
                        </ActionForm>
                      )}
                      <ActionForm action={decideMergeAction.bind(null, batchId, g.nameKey)}>
                        <input type="hidden" name="decision" value="distinct" />
                        <Button type="submit" size="sm" variant="outline">Different people</Button>
                      </ActionForm>
                    </div>
                  </div>
                );
              })}
            </div>
          </Section>
        )}

        {p.blockedMerges.length > 0 && (
          <Section title="Confirmed merges that cannot run yet" count={p.blockedMerges.length}>
            <ul className="list-disc pl-5">
              {p.blockedMerges.map((b) => (
                <li key={`${b.anchorA}|${b.anchorB}`}>{b.anchorA} and {b.anchorB}: {b.blockers.map(blockerText).join("; ")}</li>
              ))}
            </ul>
          </Section>
        )}

        {p.changes.length > 0 && (
          <Section title="Changes to existing records" count={p.changes.length}>
            <Table>
              <TableHeader><TableRow><TableHead>Record</TableHead><TableHead>Field</TableHead><TableHead>From</TableHead><TableHead>To</TableHead><TableHead /></TableRow></TableHeader>
              <TableBody>
                {p.changes.map((c, i) => (
                  <TableRow key={i}>
                    <TableCell>{c.subject}</TableCell><TableCell>{c.field}</TableCell>
                    <TableCell>{show(c.from)}</TableCell><TableCell>{show(c.to)}</TableCell>
                    <TableCell>
                      {c.kind === "keep_override" && <Badge variant="secondary">keeping staff edit</Badge>}
                      {c.kind === "override_superseded" && <Badge variant="outline">file replaces staff edit</Badge>}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Section>
        )}

        {p.ownerChanges.length > 0 && (
          <Section title="Owner changes" count={p.ownerChanges.length}>
            <ul className="list-disc pl-5">
              {p.ownerChanges.map((c) => (
                <li key={c.unitKey}>
                  {c.unitKey.split("|").join(" / ")}: {c.ended.map((e) => e.name).join(", ") || "nobody"} replaced by {c.started.join(", ") || "nobody"}
                  {c.soldReleased ? " (unit no longer marked sold)" : ""}
                </li>
              ))}
            </ul>
          </Section>
        )}

        {p.missingUnits.length > 0 && (
          <Section title="Units missing from this file" count={p.missingUnits.length}>
            <ul className="list-disc pl-5">
              {p.missingUnits.map((u) => (
                <li key={u.unitKey}>{u.unitRef} ({u.owners.join(", ") || "no owner"}): outstanding {formatCents(u.outstandingCents)}</li>
              ))}
            </ul>
            <p className="mt-2 text-muted-foreground">Choose archive or keep in the decisions above; keep is the default.</p>
          </Section>
        )}

        {p.noUsableEmail.length > 0 && (
          <Section title="Owners with no usable email" count={p.noUsableEmail.length}>
            <ul className="list-disc pl-5">
              {p.noUsableEmail.map((o) => (
                <li key={o.ownerKey}>
                  {o.name}: {o.reason === "missing" ? "no email" : o.reason === "invalid" ? `invalid email "${o.raw ?? ""}"` : "the file has no contact columns"}
                </li>
              ))}
            </ul>
          </Section>
        )}

        {(p.flags.length > 0 || p.unattributedNotes.length > 0) && (
          <Section title="Notes recognised" count={p.flags.length + p.unattributedNotes.length}>
            <ul className="list-disc pl-5">
              {p.flags.map((f, i) => (
                <li key={i}>Row {f.rowNumber}: {f.flag} {f.kind === "note_removed" ? "note removed" : "flag"} for {f.subject} (&ldquo;{f.note}&rdquo;)</li>
              ))}
              {p.unattributedNotes.map((f, i) => (
                <li key={`u${i}`}>Row {f.rowNumber}: could not tell who the note is about, so nothing was flagged (&ldquo;{f.note}&rdquo;)</li>
              ))}
            </ul>
          </Section>
        )}

        {skipped.length > 0 && (
          <Section title="Skipped rows" count={skipped.length}>
            <Table>
              <TableHeader><TableRow><TableHead>Row</TableHead><TableHead>Reason</TableHead></TableRow></TableHeader>
              <TableBody>
                {skipped.map((r) => (
                  <TableRow key={r.rowNumber}><TableCell>{r.rowNumber}</TableCell><TableCell>{r.skipReasons.map(skipReasonText).join("; ")}</TableCell></TableRow>
                ))}
              </TableBody>
            </Table>
            <Link className="mt-2 inline-block underline" href={`/api/import/${batchId}/skipped`}>Download skipped rows (CSV)</Link>
          </Section>
        )}

        <div className="flex flex-wrap items-start gap-3">
          <ActionForm action={commitAction.bind(null, batchId)} confirm="Save this import to the ledger?">
            <Button type="submit" disabled={p.undecided > 0}>Confirm import</Button>
          </ActionForm>
          <Button variant="outline" asChild><Link href={`/import/${batchId}/mapping`}>Change mapping</Link></Button>
          <ActionForm action={cancelAction.bind(null, batchId)} confirm="Cancel this import?">
            <Button type="submit" variant="outline">Cancel import</Button>
          </ActionForm>
        </div>
      </div>
    </>
  );
}
