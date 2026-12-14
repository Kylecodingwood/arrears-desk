import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { CreateDraftForm } from "@/components/automations/create-form";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listAutomations } from "@/services/automation";

export const dynamic = "force-dynamic";

export default async function Page() {
  const result = await listAutomations();
  const rows = result.ok ? result.value : [];
  return (
    <>
      <PageHeader title="Automations" description="Design an email automation and turn it on for owners" />
      <div className="flex flex-1 flex-col gap-4 p-6">
        <CreateDraftForm />
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Running</TableHead>
              <TableHead className="text-right">Held</TableHead>
              <TableHead className="text-right">Failed</TableHead>
              <TableHead className="text-right">Completed</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 && (
              <TableRow><TableCell colSpan={6} className="text-muted-foreground">No automations yet. Create a draft above.</TableCell></TableRow>
            )}
            {rows.map((a) => (
              <TableRow key={a.id}>
                <TableCell><Link className="underline" href={`/automations/${a.id}`}>{a.name}</Link></TableCell>
                <TableCell><Badge variant={a.status === "live" ? "default" : "secondary"}>{a.status}</Badge></TableCell>
                <TableCell className="text-right">{a.counts.running}</TableCell>
                <TableCell className="text-right">{a.counts.held}</TableCell>
                <TableCell className="text-right">{a.counts.failed}</TableCell>
                <TableCell className="text-right">{a.counts.completed}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  );
}
