import { describe as suite, expect, it } from "vitest";

import { describe, TIMELINE_TYPES } from "@/domain/timeline";

suite("timeline describe", () => {
  it.each(TIMELINE_TYPES)("has wording for %s", (type) => {
    const text = describe({ type, summary: "" });
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toBe(type);
  });

  it("appends the stored summary when it adds something", () => {
    expect(describe({ type: "message.sent", summary: "Reminder to kate@example.com" })).toBe(
      "Email sent: Reminder to kate@example.com",
    );
  });

  // Unknown or missing types are a typecheck error: WORDING in the domain is a
  // Record<TimelineType, string>, so adding a type without wording fails `npm run typecheck`.
});
