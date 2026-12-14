// Rendering email templates (pure). The service loads a template and passes it
// in. Every placeholder must have a value: a missing one is reported by name
// and nothing is sent.

import { formatCents } from "./money";

export type TemplateText = { subject: string; body: string };

export type TemplateVars = Record<string, string | undefined>;

export type RenderResult =
  | { ok: true; subject: string; body: string }
  | { ok: false; missing: string[] };

export const PLACEHOLDERS = [
  "owner_first_name",
  "client_name",
  "development_name",
  "unit_refs",
  "balance",
  "oldest_due_date",
  "commitment_schedule",
] as const;

const PLACEHOLDER = /\{\{\s*(\w+)\s*\}\}/g;

export function placeholdersIn(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]))];
}

export function render(template: TemplateText, vars: TemplateVars): RenderResult {
  const names = [...new Set([...placeholdersIn(template.subject), ...placeholdersIn(template.body)])];
  const missing = names.filter((name) => !vars[name]);
  if (missing.length > 0) return { ok: false, missing };
  const fill = (text: string) => text.replace(PLACEHOLDER, (_, name: string) => vars[name] ?? "");
  return { ok: true, subject: fill(template.subject), body: fill(template.body) };
}

/** An automation is not about one commitment, so it cannot use commitment_schedule. Returns the problems, empty when fine. */
export function automationTemplateErrors(template: TemplateText): string[] {
  const names = new Set([...placeholdersIn(template.subject), ...placeholdersIn(template.body)]);
  const errors: string[] = [];
  if (names.has("commitment_schedule")) {
    errors.push("commitment_schedule can only be used in the commitment confirmation email, not in an automation");
  }
  for (const name of names) {
    if (!(PLACEHOLDERS as readonly string[]).includes(name)) errors.push(`unknown placeholder: ${name}`);
  }
  return errors;
}

export type TemplateReceivable = {
  developmentName: string;
  unitRef: string;
  outstandingCents: number;
  /** Irish calendar day, YYYY-MM-DD. */
  dueDate: string;
};

export type TemplateVarsInput = {
  ownerName: string;
  clientName: string;
  /** The Receivables this email is about, all of one Client. */
  receivables: TemplateReceivable[];
  /** Manual: the owner's balance at this Client. Automation: the chaseable balance. */
  balanceCents: number;
  /** Today in Ireland, YYYY-MM-DD, to tell what is already due. */
  today: string;
  commitment?: { instalments: Array<{ dueDate: string; amountCents: number }> };
};

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** "2026-10-01" -> "1 October 2026". */
export function formatLongDate(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!m) throw new Error(`not a calendar date: ${isoDate}`);
  return `${Number.parseInt(m[3], 10)} ${MONTHS[Number.parseInt(m[2], 10) - 1]} ${m[1]}`;
}

/** "A", "A and B", "A, B and C". */
export function joinAnd(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

const unique = (items: string[]) => [...new Set(items)];

/** Values for every placeholder that can be worked out. Others stay undefined, which render() reports. */
export function templateVars(input: TemplateVarsInput): TemplateVars {
  const firstName = input.ownerName.trim().split(/\s+/)[0] || undefined;
  const dueUnpaid = input.receivables
    .filter((r) => r.outstandingCents > 0 && r.dueDate <= input.today)
    .map((r) => r.dueDate)
    .sort();
  const developments = unique(input.receivables.map((r) => r.developmentName));
  const units = unique(input.receivables.map((r) => r.unitRef));
  return {
    owner_first_name: firstName,
    client_name: input.clientName.trim() || undefined,
    development_name: developments.length > 0 ? joinAnd(developments) : undefined,
    unit_refs: units.length > 0 ? joinAnd(units) : undefined,
    balance: formatCents(input.balanceCents),
    oldest_due_date: dueUnpaid.length > 0 ? formatLongDate(dueUnpaid[0]) : undefined,
    commitment_schedule:
      input.commitment && input.commitment.instalments.length > 0
        ? input.commitment.instalments
            .map((i) => `${formatLongDate(i.dueDate)}: ${formatCents(i.amountCents)}`)
            .join("\n")
        : undefined,
  };
}
