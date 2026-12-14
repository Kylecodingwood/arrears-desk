import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  automationTemplateErrors, formatLongDate, joinAnd, render, templateVars, type TemplateText, type TemplateVarsInput,
} from "@/domain/templates";

function load(id: string): TemplateText {
  const raw = readFileSync(path.join(process.cwd(), "templates", `${id}.md`), "utf8");
  const [first, ...rest] = raw.split("\n");
  return { subject: first.replace(/^Subject:\s*/, "").trim(), body: rest.join("\n").trim() };
}

const input = (extra: Partial<TemplateVarsInput> = {}): TemplateVarsInput => ({
  ownerName: "Ciarán O'Brien",
  clientName: "Harbour Property Management",
  receivables: [{ developmentName: "Harbour View", unitRef: "HA-B01", outstandingCents: 115075, dueDate: "2026-10-01" }],
  balanceCents: 115075,
  today: "2026-11-27",
  commitment: { instalments: [{ dueDate: "2026-12-01", amountCents: 50000 }, { dueDate: "2027-01-01", amountCents: 65075 }] },
  ...extra,
});

describe("render", () => {
  it("renders the four templates with no placeholder left", () => {
    const ids = readdirSync(path.join(process.cwd(), "templates")).map((f) => f.replace(/\.md$/, "")).sort();
    expect(ids).toEqual(["commitment-confirmation", "final-reminder", "friendly-reminder", "overdue-notice"]);
    for (const id of ids) {
      const out = render(load(id), templateVars(input()));
      expect(out.ok).toBe(true);
      if (out.ok) expect(`${out.subject}\n${out.body}`).not.toMatch(/\{\{/);
    }
  });
  it("friendly-reminder: Ciarán O'Brien at HA-B01", () => {
    const out = render(load("friendly-reminder"), templateVars(input()));
    if (!out.ok) throw new Error("expected ok");
    expect(out.subject).toBe("Your Harbour View service charge");
    expect(out.body).toContain("Dear Ciarán,");
    expect(out.body).toContain("€1,150.75 on HA-B01, which was due on 1 October 2026");
  });
  it("commitment-confirmation lists one instalment per line", () => {
    const out = render(load("commitment-confirmation"), templateVars(input()));
    if (!out.ok) throw new Error("expected ok");
    expect(out.body).toContain("1 December 2026: €500.00\n1 January 2027: €650.75");
  });
  it("names the missing placeholders", () => {
    const vars = templateVars(input({ receivables: [{ developmentName: "Harbour View", unitRef: "HA-B01", outstandingCents: 100, dueDate: "2026-12-25" }], ownerName: "  " }));
    expect(render(load("friendly-reminder"), vars)).toEqual({ ok: false, missing: ["owner_first_name", "oldest_due_date"] });
    expect(render(load("commitment-confirmation"), templateVars(input({ commitment: undefined })))).toEqual({
      ok: false, missing: ["commitment_schedule"],
    });
  });
  it("an unknown placeholder is reported too", () => {
    expect(render({ subject: "Hi {{nope}}", body: "x" }, templateVars(input()))).toEqual({ ok: false, missing: ["nope"] });
  });
});

describe("templateVars", () => {
  it("joins several units and developments, and takes the oldest due unpaid date", () => {
    const vars = templateVars(input({
      receivables: [
        { developmentName: "Harbour View", unitRef: "A1", outstandingCents: 100, dueDate: "2026-10-05" },
        { developmentName: "Harbour View", unitRef: "A2", outstandingCents: 100, dueDate: "2026-09-30" },
        { developmentName: "Mill Court", unitRef: "B3", outstandingCents: 0, dueDate: "2026-01-01" },
        { developmentName: "Mill Court", unitRef: "B3", outstandingCents: 100, dueDate: "2026-12-31" },
      ],
    }));
    expect(vars.unit_refs).toBe("A1, A2 and B3");
    expect(vars.development_name).toBe("Harbour View and Mill Court");
    expect(vars.oldest_due_date).toBe("30 September 2026");
  });
  it("helpers", () => {
    expect(joinAnd(["a", "b"])).toBe("a and b");
    expect(formatLongDate("2026-10-01")).toBe("1 October 2026");
  });
});

describe("automationTemplateErrors", () => {
  it("rejects commitment_schedule and unknown placeholders", () => {
    expect(automationTemplateErrors(load("friendly-reminder"))).toEqual([]);
    expect(automationTemplateErrors(load("commitment-confirmation"))).toEqual([
      expect.stringContaining("commitment_schedule"),
    ]);
    expect(automationTemplateErrors({ subject: "{{oops}}", body: "" })).toEqual(["unknown placeholder: oops"]);
  });
});
