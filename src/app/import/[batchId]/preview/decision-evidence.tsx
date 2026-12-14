import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatCents } from "@/domain/money";
import type { ContactEvidence, DecisionItem, UnitOwnerEvidence } from "@/domain/reconcile";

import { alsoUsedByText, possibleWrongUnitText } from "./decision-text";

const rowsText = (rows: number[]) => `${rows.length === 1 ? "row" : "rows"} ${rows.join(", ")}`;

function UnitOwner({ ev }: { ev: UnitOwnerEvidence }) {
  return (
    <div className="flex flex-col gap-2">
      {ev.sameTypeAndPeriod.length > 0 && (
        <>
          <p className="text-muted-foreground">These demands have the same type and period but different owners:</p>
          <Table>
            <TableHeader>
              <TableRow><TableHead>Demand Ref</TableHead><TableHead>Owner</TableHead><TableHead>Type</TableHead><TableHead>Period</TableHead><TableHead className="text-right">Amount</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {ev.sameTypeAndPeriod.map((d) => (
                <TableRow key={d.demandRef}>
                  <TableCell>{d.demandRef}</TableCell><TableCell>{d.owner}</TableCell><TableCell>{d.demandType}</TableCell>
                  <TableCell>{d.period}</TableCell><TableCell className="text-right tabular-nums">{formatCents(d.amountCents)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      )}
      {ev.possibleWrongUnit.map((w) => (
        <p key={`${w.demandRef}|${w.otherDemandRef}`}>{possibleWrongUnitText(w)}</p>
      ))}
    </div>
  );
}

function Contact({ ev }: { ev: ContactEvidence }) {
  return (
    <div>
      <p className="text-muted-foreground">The file gives {ev.owner} more than one {ev.field}:</p>
      <ul className="list-disc pl-5">
        {ev.values.map((v) => (
          <li key={v.value}>
            {v.display} <span className="text-muted-foreground">({rowsText(v.rows)})</span>
            {v.alsoUsedBy.length > 0 && <span className="block text-destructive">{alsoUsedByText(ev.field, v.alsoUsedBy)}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The evidence for one decision, in words and tables rather than raw data. */
export function DecisionEvidence({ item }: { item: DecisionItem }) {
  if (!item.evidence) return null;
  if (item.kind === "unit_owner_conflict") return <UnitOwner ev={item.evidence as UnitOwnerEvidence} />;
  if (item.kind === "contact_conflict") return <Contact ev={item.evidence as ContactEvidence} />;
  return null;
}
