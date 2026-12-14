// Who may be emailed (pure). The single implementation of the sending rules
// 5, 8 (do not contact) and 10: every send path asks here before it creates a
// message and again before each call to the email provider.

/** manual: staff wrote it; automation: a running automation; confirmation: commitment-confirmation. */
export type EmailKind = "manual" | "automation" | "confirmation";

export type EligibilityOwner = {
  email: string | null;
  dnc: boolean;
  automationPaused: boolean;
  /** Set when the owner replied (or staff attached a reply) and nobody has resumed automations. */
  stoppedByReply: boolean;
  /** Set when this owner was merged into another one. */
  mergedIntoOwnerId: number | null;
};

export type BlockedReason = "dnc" | "no_usable_email" | "merged" | "paused" | "stopped_by_reply";

export type Eligibility = { ok: true } | { ok: false; reason: BlockedReason };

export function hasUsableEmail(owner: Pick<EligibilityOwner, "email">): boolean {
  return owner.email !== null && owner.email.trim() !== "";
}

/**
 * Rule 5: do not contact blocks every kind. Pausing and stopping on reply
 * (rule 10) only stop automations. A merged owner is never emailed.
 */
export function canEmail(owner: EligibilityOwner, kind: EmailKind): Eligibility {
  if (owner.mergedIntoOwnerId !== null) return { ok: false, reason: "merged" };
  if (owner.dnc) return { ok: false, reason: "dnc" };
  if (!hasUsableEmail(owner)) return { ok: false, reason: "no_usable_email" };
  if (kind === "automation") {
    if (owner.automationPaused) return { ok: false, reason: "paused" };
    if (owner.stoppedByReply) return { ok: false, reason: "stopped_by_reply" };
  }
  return { ok: true };
}
