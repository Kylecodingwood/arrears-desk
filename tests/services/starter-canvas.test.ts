import { describe, expect, it } from "vitest";

import { validateCanvas } from "@/domain/canvas";
import { STARTER_CANVAS } from "@/services/automation";

describe("STARTER_CANVAS (B5: a new draft starts valid)", () => {
  it("is Start connected straight to End and passes validation", () => {
    expect(STARTER_CANVAS.edges).toEqual([expect.objectContaining({ source: "start", target: "end" })]);
    expect(validateCanvas(STARTER_CANVAS)).toEqual({ ok: true, errors: [] });
  });
});
