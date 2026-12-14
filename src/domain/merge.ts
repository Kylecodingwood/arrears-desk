// Suggesting that two rows are the same person (PRODUCT_RULES rule 2).
// Suggestions come from the name only. An email, phone or address in common is
// shown to staff as evidence and never creates a suggestion: couples and
// families share inboxes. Nothing here merges anything; staff confirm.

/** A person as they appear on one Unit. The anchor is `clientKey|unitRef|nameKey`. */
export type MergePerson = {
  anchor: string;
  nameKey: string;
  name: string;
  clientName: string;
  unitRef: string;
  /** Set when this person is already an Owner in the database. */
  ownerId: number | null;
  /** True when this person appears in the file being imported. */
  inFile: boolean;
  email: string | null;
  phone: string | null;
  address: string | null;
};

export type Sameness = "same" | "different" | "unknown";

export type MergeEvidence = { email: Sameness; phone: Sameness; address: Sameness };

export type MergeDraft = {
  nameKey: string;
  /** anchorA < anchorB, as the database requires. */
  anchorA: string;
  anchorB: string;
  personA: MergePerson;
  personB: MergePerson;
  evidence: MergeEvidence;
};

export function anchorOf(clientKey: string, unit: string, nameKey: string): string {
  const clean = (s: string) => s.replace(/\|/g, " ");
  return `${clean(clientKey)}|${clean(unit)}|${clean(nameKey)}`;
}

/** `clientKey|unitRef` of an anchor: two anchors with the same unit key are on the same Unit. */
export function unitKeyOfAnchor(anchor: string): string {
  const [client, unit] = anchor.split("|");
  return `${client}|${unit}`;
}

function compare(a: string | null, b: string | null): Sameness {
  if (a === null || b === null) return "unknown";
  return a === b ? "same" : "different";
}

/**
 * One suggestion per unordered pair of people with the same name key on
 * different Units. The same person on the same Unit (Owner 1 and Owner 2 with
 * one name, or repeated rows) is one person, never a suggestion. Pairs where
 * neither side is in the file are not asked about, and two anchors that
 * already belong to the same Owner are already one person.
 */
export function suggestMerges(people: MergePerson[]): MergeDraft[] {
  const byAnchor = new Map<string, MergePerson>();
  for (const p of people) {
    const seen = byAnchor.get(p.anchor);
    byAnchor.set(p.anchor, seen ? { ...seen, inFile: seen.inFile || p.inFile } : p);
  }

  const byName = new Map<string, MergePerson[]>();
  for (const p of byAnchor.values()) {
    byName.set(p.nameKey, [...(byName.get(p.nameKey) ?? []), p]);
  }

  const drafts: MergeDraft[] = [];
  const seenPairs = new Set<string>();
  for (const group of byName.values()) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const [a, b] = group[i].anchor < group[j].anchor ? [group[i], group[j]] : [group[j], group[i]];
        if (unitKeyOfAnchor(a.anchor) === unitKeyOfAnchor(b.anchor)) continue;
        if (!a.inFile && !b.inFile) continue;
        if (a.ownerId !== null && a.ownerId === b.ownerId) continue;
        const pair = `${a.anchor}\u0000${b.anchor}`;
        if (seenPairs.has(pair)) continue;
        seenPairs.add(pair);
        drafts.push({
          nameKey: a.nameKey,
          anchorA: a.anchor,
          anchorB: b.anchor,
          personA: a,
          personB: b,
          evidence: {
            email: compare(a.email, b.email),
            phone: compare(a.phone, b.phone),
            address: compare(a.address, b.address),
          },
        });
      }
    }
  }
  return drafts.sort((x, y) => (x.anchorA + x.anchorB < y.anchorA + y.anchorB ? -1 : 1));
}

export type SuggestionGroup<T> = {
  nameKey: string;
  /** Every Unit-anchor in the group: one person with three Units is one group with three anchors. */
  anchors: string[];
  suggestions: T[];
};

/** Group suggestions by name key so staff answer once per person, not once per pair. */
export function groupByName<T extends { nameKey: string; anchorA: string; anchorB: string }>(
  suggestions: T[],
): SuggestionGroup<T>[] {
  const groups = new Map<string, SuggestionGroup<T>>();
  for (const s of suggestions) {
    const g = groups.get(s.nameKey) ?? { nameKey: s.nameKey, anchors: [], suggestions: [] };
    g.suggestions.push(s);
    for (const anchor of [s.anchorA, s.anchorB]) if (!g.anchors.includes(anchor)) g.anchors.push(anchor);
    groups.set(s.nameKey, g);
  }
  return [...groups.values()].map((g) => ({ ...g, anchors: g.anchors.sort() }));
}

// ---------------------------------------------------------------- blockers

/** What exists for an Owner outside the ledger. Read by the service from the database. */
export type OwnerHistory = {
  messages: boolean;
  commitments: boolean;
  enrollments: boolean;
  quotas: boolean;
};

export type MergeSnapshot = {
  history: Record<number, OwnerHistory>;
  /** Units each Owner currently has an ownership on. */
  currentUnitIds: Record<number, number[]>;
};

export type MergeBlocker =
  | { code: "has_history"; sources: Array<keyof OwnerHistory> }
  | { code: "same_unit"; unitIds: number[] };

/**
 * Why `absorb` cannot be folded into `keep` yet. Only already-existing Owners
 * can be blocked: a person who is new in this batch has nothing to lose.
 * The Owner being absorbed must have no messages, commitments, enrollments or
 * daily quota rows, because those rows would have to be rewritten; and the two
 * must not both be current owners of one Unit.
 */
export function mergeBlockers(
  keep: { ownerId: number | null },
  absorb: { ownerId: number | null },
  snapshot: MergeSnapshot,
): MergeBlocker[] {
  if (keep.ownerId === null || absorb.ownerId === null) return [];
  const blockers: MergeBlocker[] = [];
  const h = snapshot.history[absorb.ownerId];
  if (h) {
    const sources = (["messages", "commitments", "enrollments", "quotas"] as const).filter((k) => h[k]);
    if (sources.length > 0) blockers.push({ code: "has_history", sources });
  }
  const mine = new Set(snapshot.currentUnitIds[keep.ownerId] ?? []);
  const shared = (snapshot.currentUnitIds[absorb.ownerId] ?? []).filter((u) => mine.has(u));
  if (shared.length > 0) blockers.push({ code: "same_unit", unitIds: shared });
  return blockers;
}
