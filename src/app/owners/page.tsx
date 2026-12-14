import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { formatDateTime } from "@/components/owners/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatCents } from "@/domain/money";
import { listUnmatched } from "@/services/messaging";
import { listOwners, type OwnerFilter } from "@/services/owners";

export const dynamic = "force-dynamic";

const FILTERS: Array<{ value: OwnerFilter; label: string }> = [
  { value: "dnc", label: "Do not contact" },
  { value: "disputed", label: "Disputed" },
  { value: "held", label: "Automation held" },
  { value: "broken", label: "Commitment broken" },
];

const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] ?? "" : v ?? "");

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const q = one(params.q).trim();
  const sortParam = one(params.sort);
  const sort = sortParam === "balance" || sortParam === "last_reply" ? sortParam : "name";
  const rawFilter = params.filter;
  const filter = (Array.isArray(rawFilter) ? rawFilter : rawFilter ? [rawFilter] : []).filter((f): f is OwnerFilter =>
    FILTERS.some((x) => x.value === f),
  );
  const missing = one(params.missing);

  const result = await listOwners({ search: q || undefined, sort, filter });
  const unmatched = await listUnmatched();
  let rows = result.ok ? result.value : [];
  if (missing === "email") rows = rows.filter((r) => !r.email);
  if (missing === "phone") rows = rows.filter((r) => !r.phone);
  const unmatchedCount = unmatched.ok ? unmatched.value.length : 0;

  return (
    <>
      <PageHeader
        title="Owners"
        description="Everyone who owes a service charge"
        actions={<Link className="text-sm underline" href="/owners/unmatched">Unmatched replies ({unmatchedCount})</Link>}
      />
      <div className="flex flex-1 flex-col gap-4 p-6">
        <form method="get" className="flex flex-wrap items-end gap-3">
          <Input name="q" defaultValue={q} placeholder="Search name, email, unit, development" className="max-w-xs" />
          <label className="text-sm">Sort
            <select name="sort" defaultValue={sort} className="ml-2 h-8 rounded-lg border border-input bg-transparent px-2 text-sm">
              <option value="name">Name</option>
              <option value="balance">Balance (highest)</option>
              <option value="last_reply">Last message (newest)</option>
            </select>
          </label>
          <label className="text-sm">Missing
            <select name="missing" defaultValue={missing} className="ml-2 h-8 rounded-lg border border-input bg-transparent px-2 text-sm">
              <option value="">Nothing</option>
              <option value="email">Email</option>
              <option value="phone">Phone</option>
            </select>
          </label>
          {FILTERS.map((f) => (
            <label key={f.value} className="flex items-center gap-1 text-sm">
              <input type="checkbox" name="filter" value={f.value} defaultChecked={filter.includes(f.value)} /> {f.label}
            </label>
          ))}
          <Button type="submit">Apply</Button>
        </form>
        {!result.ok && <p className="text-sm text-destructive">{result.message}</p>}
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No owners match.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Owner</TableHead><TableHead>Status</TableHead><TableHead>Balance</TableHead>
                <TableHead>Developments and units</TableHead><TableHead>Contact</TableHead><TableHead>Last message</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.ownerId}>
                  <TableCell><Link className="font-medium underline" href={`/owners/${r.ownerId}`}>{r.name}</Link></TableCell>
                  <TableCell className="whitespace-normal">
                    <div className="flex flex-wrap gap-1">
                      {r.badges.map((b) => <Badge key={b.kind} variant={b.kind === "dnc" || b.kind === "commitment_broken" ? "destructive" : "secondary"}>{b.label}</Badge>)}
                    </div>
                  </TableCell>
                  <TableCell>
                    {r.balances.length === 0 ? "-" : r.balances.map((b) => <div key={b.clientId}>{formatCents(b.balanceCents)} <span className="text-muted-foreground">{b.clientName}</span></div>)}
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    {r.units.map((u) => `${u.developmentName} ${u.unitRef}`).join(", ") || "-"}
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    <div>{r.email ?? <span className="text-muted-foreground">no email</span>}</div>
                    <div>{r.phone ?? <span className="text-muted-foreground">no phone</span>}</div>
                  </TableCell>
                  <TableCell>{r.lastReplyAt ? formatDateTime(r.lastReplyAt) : "-"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    </>
  );
}
