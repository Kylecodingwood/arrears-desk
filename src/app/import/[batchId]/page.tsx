import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { irishDate } from "@/lib/irish-time";
import { listBatches, type CommitSummary } from "@/services/import";

export const dynamic = "force-dynamic";

const LABELS: Array<[string, string]> = [
  ["clientsCreated", "Clients created"], ["developmentsCreated", "Developments created"], ["unitsCreated", "Units created"],
  ["unitsArchived", "Units archived"], ["unitsUnarchived", "Units unarchived"], ["ownersCreated", "Owners created"],
  ["ownersUpdated", "Owners updated"], ["ownersMerged", "Owners merged"], ["ownershipsStarted", "Ownerships started"],
  ["ownershipsEnded", "Ownerships ended"], ["receivablesCreated", "Receivables created"], ["receivablesUpdated", "Receivables updated"],
];

export default async function Page({ params }: { params: Promise<{ batchId: string }> }) {
  const raw = (await params).batchId;
  if (!/^\d+$/.test(raw)) notFound();
  const batchId = Number.parseInt(raw, 10);
  const all = await listBatches();
  if (!all.ok) throw new Error(all.message);
  const batch = all.value.find((b) => b.id === batchId);
  if (!batch) notFound();
  if (batch.status === "uploaded" || batch.status === "mapped") redirect(`/import/${batchId}/mapping`);
  if (batch.status === "previewed") redirect(`/import/${batchId}/preview`);

  // markCommitted stores the commit result under summary.commit (the top level holds the preview's counts).
  const stored = (batch.summary ?? {}) as { commit?: Partial<CommitSummary> };
  const summary = (stored.commit ?? {}) as Record<string, unknown> & { rows?: Partial<CommitSummary["rows"]> };
  const rows = summary.rows ?? {};
  const skipped = rows.skipped ?? 0;

  return (
    <>
      <PageHeader title="Import result" description={batch.fileName} />
      <div className="flex flex-1 flex-col gap-6 p-6">
        {batch.status === "cancelled" ? (
          <Card><CardContent className="pt-4 text-sm">This import was cancelled. Nothing was saved.</CardContent></Card>
        ) : (
          <>
            <Card>
              <CardHeader>
                <CardTitle>
                  Imported {batch.committedAt ? irishDate(batch.committedAt) : ""}: {batch.rowCount} rows
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3 text-sm">
                <div className="flex flex-wrap gap-4">
                  <span><b>{rows.create ?? 0}</b> new</span>
                  <span><b>{rows.update ?? 0}</b> updated</span>
                  <span><b>{rows.unchanged ?? 0}</b> no change</span>
                  <span><b>{rows.deduplicated ?? 0}</b> duplicates in file</span>
                  <span><b>{skipped}</b> skipped</span>
                </div>
                <ul className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
                  {LABELS.map(([key, label]) => (
                    <li key={key}>{label}: <b>{String(summary[key] ?? 0)}</b></li>
                  ))}
                </ul>
                {skipped > 0 ? (
                  <div>
                    <Button asChild variant="outline"><a href={`/api/import/${batchId}/skipped`}>Download skipped rows (CSV)</a></Button>
                  </div>
                ) : (
                  <p className="text-muted-foreground">No rows were skipped.</p>
                )}
              </CardContent>
            </Card>
            <div><Button asChild variant="outline"><Link href="/import">Back to imports</Link></Button></div>
          </>
        )}
      </div>
    </>
  );
}
