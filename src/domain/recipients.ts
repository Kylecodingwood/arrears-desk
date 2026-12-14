// Who gets a message about a Unit (pure). Rule 6: joint owners each get their
// own email, in their own conversation; one without a usable address is
// skipped with a reason and never blocks the others.

import { canEmail, type BlockedReason, type EligibilityOwner, type EmailKind } from "./eligibility";

export type UnitOwner = EligibilityOwner & { ownerId: number };

export type Recipient = { ownerId: number; email: string };
export type SkippedRecipient = { ownerId: number; reason: BlockedReason };

export type UnitRecipients = {
  recipients: Recipient[];
  skipped: SkippedRecipient[];
};

/** `owners` are the Unit's current owners. Output keeps their order. */
export function recipientsForUnit(owners: UnitOwner[], kind: EmailKind = "manual"): UnitRecipients {
  const recipients: Recipient[] = [];
  const skipped: SkippedRecipient[] = [];
  const seen = new Set<number>();
  for (const owner of owners) {
    if (seen.has(owner.ownerId)) continue;
    seen.add(owner.ownerId);
    const verdict = canEmail(owner, kind);
    if (verdict.ok && owner.email) recipients.push({ ownerId: owner.ownerId, email: owner.email });
    else if (!verdict.ok) skipped.push({ ownerId: owner.ownerId, reason: verdict.reason });
  }
  return { recipients, skipped };
}
