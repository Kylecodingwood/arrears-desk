import { describe, expect, it } from "vitest";

import { canEmail, type EligibilityOwner, type EmailKind } from "@/domain/eligibility";

const owner = (extra: Partial<EligibilityOwner> = {}): EligibilityOwner => ({
  email: "a@example.com", dnc: false, automationPaused: false, stoppedByReply: false, mergedIntoOwnerId: null, ...extra,
});
const KINDS: EmailKind[] = ["manual", "automation", "confirmation"];

describe("canEmail", () => {
  it("allows a normal owner for every kind", () => {
    for (const kind of KINDS) expect(canEmail(owner(), kind)).toEqual({ ok: true });
  });
  it("do not contact blocks every kind", () => {
    for (const kind of KINDS) expect(canEmail(owner({ dnc: true }), kind)).toEqual({ ok: false, reason: "dnc" });
  });
  it("paused and stopped by reply only block automation", () => {
    for (const extra of [{ automationPaused: true }, { stoppedByReply: true }]) {
      expect(canEmail(owner(extra), "manual")).toEqual({ ok: true });
      expect(canEmail(owner(extra), "confirmation")).toEqual({ ok: true });
    }
    expect(canEmail(owner({ automationPaused: true }), "automation")).toEqual({ ok: false, reason: "paused" });
    expect(canEmail(owner({ stoppedByReply: true }), "automation")).toEqual({ ok: false, reason: "stopped_by_reply" });
  });
  it("a merged owner is blocked for every kind", () => {
    for (const kind of KINDS) expect(canEmail(owner({ mergedIntoOwnerId: 7 }), kind)).toEqual({ ok: false, reason: "merged" });
  });
  it("needs a usable email for every kind", () => {
    for (const email of [null, "", "  "]) {
      for (const kind of KINDS) expect(canEmail(owner({ email }), kind)).toEqual({ ok: false, reason: "no_usable_email" });
    }
  });
  it("do not contact wins over a missing email", () => {
    expect(canEmail(owner({ dnc: true, email: null }), "manual")).toEqual({ ok: false, reason: "dnc" });
  });
});
