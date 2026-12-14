// The work behind `npm run seed:demo`, as a function so a scenario can run it against the test database.
//
// The seed never guesses on staff's behalf. Every decision the preview asks for gets the most conservative
// answer, the same for any data:
//   - contact conflict: Use none (keep what is on record; a new owner gets none)
//   - unit owner conflict: Skip these rows
//   - missing unit: Keep
//   - merge suggestions: not answered at all; they stay pending, so nobody is merged (rule 2 wants staff to
//     confirm every merge, and a merge cannot be undone)
// Anything uncertain is therefore left for staff to sort out on the pages afterwards.

import { readFileSync } from "node:fs";
import path from "node:path";

import type { DecisionItem, Preview } from "@/domain/reconcile";

export const SEED_FILES = ["owners-and-receivables.csv", "owners-and-receivables-update.csv"] as const;

// Dates in the sample files are day first (the files contain 31/10/2026).
const DATE_FORMAT = "DD/MM" as const;

/** The conservative answer for each kind of decision. */
export function conservativeChoice(item: DecisionItem): unknown {
  if (item.kind === "contact_conflict") return { value: null };
  if (item.kind === "unit_owner_conflict") return { skip: true };
  return "keep";
}

export type SeededFile = { name: string; skipped: true } | { name: string; skipped: false; preview: Preview };

export async function seedDemo(options: { dataDir?: string; log?: (line: string) => void } = {}): Promise<SeededFile[]> {
  const svc = await import("@/services/import");
  const dataDir = options.dataDir ?? path.join(process.cwd(), "data");
  const log = options.log ?? (() => {});
  const out: SeededFile[] = [];

  for (const name of SEED_FILES) {
    const content = readFileSync(path.join(dataDir, name), "utf8");
    const uploaded = await svc.uploadBatch({ fileName: name, content });
    if (!uploaded.ok) throw new Error(`${name}: ${uploaded.message}`);
    const { batchId } = uploaded.value;
    if (uploaded.value.sameFileImportedAt) {
      await svc.cancelBatch({ batchId });
      log(`${name}: already imported, skipped`);
      out.push({ name, skipped: true });
      continue;
    }

    const mapped = await svc.saveMapping({ batchId, mapping: uploaded.value.suggestedMapping, dateFormat: DATE_FORMAT });
    if (!mapped.ok) throw new Error(`${name}: ${mapped.message}`);

    // Answer what the preview asks, one round at a time, until nothing is left to decide.
    let preview: Preview;
    for (let round = 0; ; round++) {
      if (round > 20) throw new Error(`${name}: decisions did not settle`);
      const previewed = await svc.previewBatch({ batchId });
      if (!previewed.ok) throw new Error(`${name}: ${previewed.message}`);
      preview = previewed.value;

      let answered = 0;
      for (const item of preview.decisionsRequired) {
        // Answer every item nobody has answered yet, including ones the preview pre-selected (inferred):
        // a suggestion is still a guess.
        if (item.choice !== null && !item.inferred) continue;
        const saved = await svc.saveDecision({ batchId, kind: item.kind, subjectKey: item.subjectKey, choice: conservativeChoice(item) });
        if (!saved.ok) throw new Error(`${name}: ${saved.message}`);
        answered++;
      }
      if (answered === 0) break;
    }

    const committed = await svc.commitBatch({ batchId });
    if (!committed.ok) throw new Error(`${name}: ${committed.message}`);
    const s = committed.value.summary;
    log(
      `${name}: imported (${s.rows.create} new, ${s.rows.update} updated, ${s.rows.unchanged} unchanged, ${s.rows.skipped} skipped; ` +
        `${s.ownersCreated} owners, ${s.ownersMerged} merged, ${s.receivablesCreated} receivables)`,
    );
    out.push({ name, skipped: false, preview });
  }
  return out;
}
