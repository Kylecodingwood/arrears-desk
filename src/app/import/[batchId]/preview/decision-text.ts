// Words for the preview page's decisions: the buttons, what each one does, and
// the evidence sentences. Pure, so the wording is tested without a page.

import type { ContactEvidence, DecisionItem, UnitOwnerEvidence } from "@/domain/reconcile";

export type Choice = { label: string; value: unknown; effect: string };

const list = (refs: string[]) => [...refs].sort().join(", ");

const FIELD_NAME: Record<ContactEvidence["field"], string> = { email: "email", phone: "phone", address: "address" };

/** "D-1315 (Aoife Byrne) has the same type, period and amount as Aoife Byrne's D-1007 on RI-S05, so …" */
export function possibleWrongUnitText(w: UnitOwnerEvidence["possibleWrongUnit"][number]): string {
  return `${w.demandRef} (${w.owner}) has the same type, period and amount as ${w.owner}'s ${w.otherDemandRef} on ${w.otherUnitRef}, so its Unit Ref may have been entered wrong.`;
}

/** "This email is also Liam Gallagher's (MI-101)." */
export function alsoUsedByText(field: ContactEvidence["field"], others: ContactEvidence["values"][number]["alsoUsedBy"]): string {
  const who = others.map((o) => `${o.owner}'s (${o.unitRef})`);
  const joined = who.length > 1 ? `${who.slice(0, -1).join(", ")} and ${who.at(-1)}` : who[0];
  return `This ${FIELD_NAME[field]} is also ${joined}.`;
}

function ownerChoices(item: DecisionItem): Choice[] {
  const ev = item.evidence as UnitOwnerEvidence;
  const unit = item.subjectKey.split("|").at(-1) ?? item.subjectKey;
  const all = ev.unitDemands.map((d) => d.demandRef);
  return [
    ...item.options.map((o) => {
      const opt = o as { ownerNameKey: string; name: string };
      const kept = ev.unitDemands.filter((d) => d.ownerNameKey === opt.ownerNameKey).map((d) => d.demandRef);
      const skipped = ev.unitDemands.filter((d) => d.ownerNameKey !== opt.ownerNameKey).map((d) => d.demandRef);
      const keeps = `${opt.name} becomes the owner of ${unit}; ${list(kept)} ${kept.length === 1 ? "is" : "are"} kept.`;
      return {
        label: `Owner is ${opt.name}`,
        value: { ownerNameKey: opt.ownerNameKey },
        effect: skipped.length ? `${keeps} ${list(skipped)} will be skipped, reason unit_owner_not_chosen.` : keeps,
      };
    }),
    {
      label: "Skip these rows",
      value: { skip: true },
      effect: `Nothing on ${unit} is imported: ${list(all)} will be skipped, reason unit_owner_conflict_skipped.`,
    },
  ];
}

function contactChoices(item: DecisionItem): Choice[] {
  const ev = item.evidence as ContactEvidence;
  const field = FIELD_NAME[ev.field];
  return [
    ...ev.values.map((v) => ({
      label: v.display,
      value: { value: v.value },
      effect: `${ev.owner}'s ${field} is saved as ${v.display}.`,
    })),
    {
      label: "Use none",
      value: { value: null },
      effect: `None of these is saved; ${ev.owner}'s current ${field} is kept (an owner new in this import has none).`,
    },
  ];
}

export function choicesFor(item: DecisionItem): Choice[] {
  if (item.kind === "unit_owner_conflict") return ownerChoices(item);
  if (item.kind === "contact_conflict") return contactChoices(item);
  const unit = item.subjectKey.split("|").at(-1) ?? item.subjectKey;
  return [
    { label: "Archive the unit", value: "archive", effect: `${unit} is archived: its receivables stay on record and are shown separately, but leave the balance and are no longer chased. Its current owners' timelines note it.` },
    { label: "Keep the unit", value: "keep", effect: `${unit} stays as it is and its receivables are still chased.` },
  ];
}
