// Drives the import service the way the pages do: upload, map, preview,
// answer what staff must answer, preview again, commit.
import { readFileSync } from "node:fs";

import type { DecisionItem, Preview } from "@/domain/reconcile";
import { check, testPool } from "./db";

export const ORIGINAL = "data/owners-and-receivables.csv";
export const UPDATE = "data/owners-and-receivables-update.csv";
export const fileText = (path: string): string => readFileSync(path, "utf8");

export async function count(table: string): Promise<number> {
  // Table names are literals from the scenarios.
  const { rows } = await testPool.query<{ n: string }>(`select count(*) as n from ${table}`);
  return Number.parseInt(rows[0].n, 10);
}

export const LEDGER_TABLES = ["client", "development", "unit", "owner", "unit_ownership", "receivable"] as const;

export async function ledgerCounts(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of LEDGER_TABLES) out[t] = await count(t);
  return out;
}

export type ImportOptions = {
  fileName?: string;
  /** Answer for an item the preview could not infer; return undefined to leave it open. */
  decide?: (item: DecisionItem) => unknown;
  merges?: Record<string, "merge" | "distinct" | "pending">;
  /** Stop after the last preview. */
  commit?: boolean;
};

export async function runImport(content: string, options: ImportOptions = {}) {
  const svc = await import("@/services/import");
  const up = await svc.uploadBatch({ fileName: options.fileName ?? "file.csv", content });
  check(up.ok, "upload succeeds");
  const batchId = up.value.batchId;
  const mapped = await svc.saveMapping({ batchId, mapping: up.value.suggestedMapping, dateFormat: "DD/MM" });
  check(mapped.ok, "mapping saved");
  let pv = await svc.previewBatch({ batchId });
  check(pv.ok, "preview succeeds");

  for (const [nameKey, decision] of Object.entries(options.merges ?? {})) {
    const r = await svc.decideMergeSuggestion({ batchId, nameKey, decision });
    check(r.ok, `merge answer for ${nameKey}`);
  }
  for (const item of pv.value.decisionsRequired) {
    if (item.choice !== null && item.kind !== "missing_unit") continue;
    const choice = options.decide?.(item);
    if (choice === undefined) continue;
    const r = await svc.saveDecision({ batchId, kind: item.kind, subjectKey: item.subjectKey, choice });
    check(r.ok, `decision for ${item.subjectKey}`);
  }
  pv = await svc.previewBatch({ batchId });
  check(pv.ok, "second preview succeeds");
  const preview: Preview = pv.value;
  if (options.commit === false) return { svc, batchId, preview };
  const commit = await svc.commitBatch({ batchId });
  return { svc, batchId, preview, commit };
}
