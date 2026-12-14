import { describe, expect, it } from "vitest";

import { recipientsForUnit, type UnitOwner } from "@/domain/recipients";

const o = (ownerId: number, email: string | null, extra: Partial<UnitOwner> = {}): UnitOwner => ({
  ownerId, email, dnc: false, automationPaused: false, stoppedByReply: false, mergedIntoOwnerId: null, ...extra,
});

describe("recipientsForUnit", () => {
  it("HA-A04: of two joint owners only the one with an email is sent to, with the reason for the other", () => {
    const result = recipientsForUnit([o(1, "niamh@example.com"), o(2, null)]);
    expect(result.recipients).toEqual([{ ownerId: 1, email: "niamh@example.com" }]);
    expect(result.skipped).toEqual([{ ownerId: 2, reason: "no_usable_email" }]);
  });
  it("sends to each joint owner who can be emailed, one entry each", () => {
    const result = recipientsForUnit([o(1, "a@example.com"), o(2, "b@example.com"), o(1, "a@example.com")]);
    expect(result.recipients.map((r) => r.ownerId)).toEqual([1, 2]);
    expect(result.skipped).toEqual([]);
  });
  it("skips a do-not-contact joint owner and still sends to the other", () => {
    const result = recipientsForUnit([o(1, "a@example.com", { dnc: true }), o(2, "b@example.com")]);
    expect(result.recipients.map((r) => r.ownerId)).toEqual([2]);
    expect(result.skipped).toEqual([{ ownerId: 1, reason: "dnc" }]);
  });
  it("a paused owner is still a manual recipient but not an automation one", () => {
    const owners = [o(1, "a@example.com", { automationPaused: true })];
    expect(recipientsForUnit(owners, "manual").recipients).toHaveLength(1);
    expect(recipientsForUnit(owners, "automation").skipped).toEqual([{ ownerId: 1, reason: "paused" }]);
  });
});
