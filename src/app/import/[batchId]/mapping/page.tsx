import { notFound, redirect } from "next/navigation";

import { ActionForm } from "@/app/import/action-form";
import { cancelAction, saveMappingAction } from "@/app/import/actions";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getMappingStep } from "@/services/import";

export const dynamic = "force-dynamic";

const FIELDS: Array<{ name: string; label: string; required: boolean }> = [
  { name: "client", label: "Client", required: true },
  { name: "development", label: "Development", required: true },
  { name: "block", label: "Block", required: false },
  { name: "unitRef", label: "Unit Ref", required: true },
  { name: "owner1", label: "Owner 1", required: true },
  { name: "owner2", label: "Owner 2", required: false },
  { name: "email", label: "Email", required: false },
  { name: "phone", label: "Phone", required: false },
  { name: "address1", label: "Address line 1", required: false },
  { name: "address2", label: "Address line 2", required: false },
  { name: "town", label: "Town", required: false },
  { name: "county", label: "County", required: false },
  { name: "postcode", label: "Postcode", required: false },
  { name: "demandRef", label: "Demand Ref", required: true },
  { name: "demandType", label: "Demand Type", required: false },
  { name: "period", label: "Period", required: false },
  { name: "amount", label: "Amount", required: true },
  { name: "paid", label: "Paid", required: false },
  { name: "dueDate", label: "Due Date", required: true },
  { name: "notes", label: "Notes", required: false },
];

export default async function Page({ params }: { params: Promise<{ batchId: string }> }) {
  const raw = (await params).batchId;
  if (!/^\d+$/.test(raw)) notFound();
  const batchId = Number.parseInt(raw, 10);
  const result = await getMappingStep({ batchId });
  if (!result.ok) {
    if (result.code === "batch_not_found") notFound();
    throw new Error(result.message);
  }
  const step = result.value;
  if (step.status === "committed") redirect(`/import/${batchId}`);
  if (step.status === "cancelled") redirect("/import");

  const candidates = step.dateFormatInference.candidates;
  const chosen = step.dateFormat ?? (candidates.length === 1 ? candidates[0] : null);
  const evidence = step.dateFormatInference.evidence;
  const mapping = step.mapping as Record<string, number | undefined>;

  return (
    <>
      <PageHeader title="Map columns" description="Match the file's columns to ArrearsDesk's fields" />
      <div className="flex flex-1 flex-col gap-6 p-6">
        <ActionForm action={saveMappingAction.bind(null, batchId)} className="flex flex-col gap-6">
          <Card>
            <CardHeader><CardTitle>Columns</CardTitle></CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {FIELDS.map((f) => (
                <label key={f.name} className="flex flex-col gap-1 text-sm">
                  <span className="font-medium">{f.label}{f.required ? " *" : ""}</span>
                  <select
                    name={`map_${f.name}`}
                    defaultValue={mapping[f.name] === undefined ? "" : String(mapping[f.name])}
                    className="h-8 rounded-lg border bg-background px-2 text-sm"
                  >
                    <option value="">Not in the file</option>
                    {step.header.map((h, i) => <option key={i} value={i}>{h}</option>)}
                  </select>
                </label>
              ))}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Date format</CardTitle></CardHeader>
            <CardContent className="flex flex-col gap-2 text-sm">
              <p className="text-muted-foreground">
                {candidates.length === 1
                  ? `The dates in the file only make sense as ${candidates[0]}/YYYY.`
                  : "The dates in the file do not show which way round they are. Choose the format they use."}
                {evidence.firstExample ? ` Example proving day first: ${evidence.firstExample}.` : ""}
                {evidence.secondExample ? ` Example proving month first: ${evidence.secondExample}.` : ""}
              </p>
              {(["DD/MM", "MM/DD"] as const).map((fmt) => (
                <label key={fmt} className="flex items-center gap-2">
                  <input type="radio" name="dateFormat" value={fmt} defaultChecked={chosen === fmt} required />
                  {fmt}/YYYY
                </label>
              ))}
            </CardContent>
          </Card>
          <div className="flex gap-2"><Button type="submit">Save and preview</Button></div>
        </ActionForm>
        <Card>
          <CardHeader><CardTitle>First rows of the file</CardTitle></CardHeader>
          <CardContent className="overflow-x-auto">
            <Table>
              <TableHeader><TableRow>{step.header.map((h, i) => <TableHead key={i}>{h}</TableHead>)}</TableRow></TableHeader>
              <TableBody>
                {step.sampleRows.map((row, r) => (
                  <TableRow key={r}>{row.map((c, i) => <TableCell key={i}>{c}</TableCell>)}</TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
        <ActionForm action={cancelAction.bind(null, batchId)} confirm="Cancel this import?">
          <Button type="submit" variant="outline">Cancel import</Button>
        </ActionForm>
      </div>
    </>
  );
}
