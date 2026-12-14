// The import batch state machine, and the checks on a column mapping. The
// database update repeats the old status in its WHERE clause, so a stale
// caller changes nothing.
import { REQUIRED_FIELDS, type ColumnMapping, type FieldName } from "./reconcile";

export const BATCH_STATUSES = ["uploaded", "mapped", "previewed", "committed", "cancelled"] as const;
export type BatchStatus = (typeof BATCH_STATUSES)[number];

const TRANSITIONS: Record<BatchStatus, readonly BatchStatus[]> = {
  uploaded: ["mapped", "cancelled"],
  // Saving the mapping again keeps the batch mapped; staff can also go back to uploaded.
  mapped: ["mapped", "uploaded", "previewed", "cancelled"],
  // Re-previewing keeps it previewed; changing the mapping drops it back to mapped.
  previewed: ["previewed", "mapped", "committed", "cancelled"],
  committed: [],
  cancelled: [],
};

export function canTransition(from: BatchStatus, to: BatchStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function isTerminal(status: BatchStatus): boolean {
  return TRANSITIONS[status].length === 0;
}

/** The statuses a batch may be in for `to` to be legal: used for the `where status in (...)` condition. */
export function statusesBefore(to: BatchStatus): BatchStatus[] {
  return BATCH_STATUSES.filter((from) => canTransition(from, to));
}

// ---------------------------------------------------------------- column mapping

const HEADER_NAMES: Record<FieldName, string> = {
  client: "client", development: "development", block: "block", unitRef: "unitref",
  owner1: "owner1", owner2: "owner2", email: "owneremail", phone: "ownerphone",
  address1: "corraddress1", address2: "corraddress2", town: "corrtown", county: "corrcounty",
  postcode: "corrpostcode", demandRef: "demandref", demandType: "demandtype", period: "period",
  amount: "amount", paid: "paid", dueDate: "duedate", notes: "notes",
};

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Fill the mapping from header names (ignoring case, spaces and punctuation). Columns that match nothing stay unmapped. */
export function suggestMapping(header: string[]): ColumnMapping {
  const mapping: ColumnMapping = {};
  const used = new Set<number>();
  for (const field of Object.keys(HEADER_NAMES) as FieldName[]) {
    const i = header.findIndex((h, idx) => !used.has(idx) && squash(h) === HEADER_NAMES[field]);
    if (i >= 0) {
      mapping[field] = i;
      used.add(i);
    }
  }
  return mapping;
}

export type MappingProblem =
  | { code: "client_column_required"; message: string }
  | { code: "required_column_missing"; message: string; fields: FieldName[] }
  | { code: "mapping_duplicate_column"; message: string; columns: number[] }
  | { code: "mapping_column_invalid"; message: string; fields: FieldName[] };

/** Why a mapping cannot be confirmed, or null. Client is checked first (TBD-08), then the other required fields. */
export function mappingProblem(mapping: ColumnMapping, columnCount: number): MappingProblem | null {
  const entries = (Object.entries(mapping) as Array<[FieldName, number | undefined]>).filter(
    (e): e is [FieldName, number] => e[1] !== undefined,
  );
  const bad = entries.filter(([, i]) => !Number.isInteger(i) || i < 0 || i >= columnCount).map(([f]) => f);
  if (bad.length > 0) return { code: "mapping_column_invalid", message: `Column does not exist in the file for: ${bad.join(", ")}`, fields: bad };
  if (mapping.client === undefined) return { code: "client_column_required", message: "Map a column to Client" };
  const missing = REQUIRED_FIELDS.filter((f) => mapping[f] === undefined);
  if (missing.length > 0) return { code: "required_column_missing", message: `Map a column to: ${missing.join(", ")}`, fields: [...missing] };
  const seen = new Set<number>();
  const dup = new Set<number>();
  for (const [, i] of entries) (seen.has(i) ? dup : seen).add(i);
  if (dup.size > 0) return { code: "mapping_duplicate_column", message: "Two fields are mapped to the same column", columns: [...dup] };
  return null;
}
