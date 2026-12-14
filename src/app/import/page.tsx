import Link from "next/link";

import { ActionForm } from "@/app/import/action-form";
import { uploadAction } from "@/app/import/actions";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { irishDate } from "@/lib/irish-time";
import { listBatches } from "@/services/import";

export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<string, string> = {
  uploaded: "Needs mapping", mapped: "Needs preview", previewed: "Ready to review", committed: "Imported", cancelled: "Cancelled",
};

function hrefFor(id: number, status: string): string {
  if (status === "committed") return `/import/${id}`;
  if (status === "uploaded" || status === "mapped") return `/import/${id}/mapping`;
  if (status === "previewed") return `/import/${id}/preview`;
  return `/import/${id}`;
}

export default async function Page() {
  const result = await listBatches();
  const batches = result.ok ? result.value : [];
  return (
    <>
      <PageHeader title="Import" description="Owners and receivables from a CSV" />
      <div className="flex flex-1 flex-col gap-6 p-6">
        <Card>
          <CardHeader><CardTitle>Upload a CSV</CardTitle></CardHeader>
          <CardContent>
            <ActionForm action={uploadAction} className="flex flex-wrap items-center gap-3">
              <Input type="file" name="file" accept=".csv,text/csv" required className="max-w-sm" />
              <Button type="submit">Upload</Button>
            </ActionForm>
            <p className="mt-2 text-sm text-muted-foreground">
              Next you will map the columns and confirm the date format, then preview before anything is saved.
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Import history</CardTitle></CardHeader>
          <CardContent>
            {!result.ok && <p className="text-sm text-destructive">{result.message}</p>}
            {batches.length === 0 ? (
              <p className="text-sm text-muted-foreground">No files uploaded yet.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>File</TableHead><TableHead>Rows</TableHead><TableHead>Status</TableHead>
                    <TableHead>Uploaded</TableHead><TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {batches.map((b) => (
                    <TableRow key={b.id}>
                      <TableCell>{b.fileName}</TableCell>
                      <TableCell>{b.rowCount}</TableCell>
                      <TableCell><Badge variant={b.status === "committed" ? "default" : "secondary"}>{STATUS_LABEL[b.status] ?? b.status}</Badge></TableCell>
                      <TableCell>{irishDate(b.createdAt)}</TableCell>
                      <TableCell className="text-right">
                        {b.status !== "cancelled" && (
                          <Link className="text-sm underline" href={hrefFor(b.id, b.status)}>
                            {b.status === "committed" ? "Result" : "Continue"}
                          </Link>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
