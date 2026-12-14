import { describe, expect, it } from "vitest";

import { canTransition, toGraph, validateCanvas, type Canvas, type CanvasEdge, type CanvasNode } from "@/domain/canvas";

const n = (id: string, type: string, data: CanvasNode["data"] = {}): CanvasNode => ({ id, type, position: { x: 0, y: 0 }, data });
const e = (source: string, target: string, sourceHandle?: string): CanvasEdge => ({ source, target, sourceHandle });
const send = (id: string) => n(id, "send", { subject: "Reminder", body: "Hi {{owner_first_name}}, you owe {{balance}}" });

// Start -> Send -> Wait -> Branch(yes: End, no: Send -> End)
const valid = (): Canvas => ({
  nodes: [n("s", "start"), send("m1"), n("w", "wait", { minutes: 60 }), n("b", "branch", { question: "replied" }), send("m2"), n("e1", "end"), n("e2", "end")],
  edges: [e("s", "m1"), e("m1", "w"), e("w", "b"), e("b", "e1", "yes"), e("b", "m2", "no"), e("m2", "e2")],
});

const codes = (c: Canvas) => validateCanvas(c).errors.map((x) => x.code);

describe("validateCanvas", () => {
  it("accepts a valid canvas", () => {
    expect(validateCanvas(valid())).toEqual({ ok: true, errors: [] });
  });
  it("reports a cycle, Wait included, and says which steps", () => {
    const c = valid();
    c.edges = c.edges.filter((x) => x.source !== "m2").concat(e("m2", "w"));
    const cycle = validateCanvas(c).errors.find((x) => x.code === "cycle");
    expect(cycle?.message).toMatch(/loop/);
    expect(cycle?.message).toMatch(/Wait/);
    expect(validateCanvas(c).ok).toBe(false);
  });
  it("reports a self loop", () => {
    const c = valid();
    c.edges.push(e("m1", "m1"));
    expect(codes(c)).toContain("self_loop");
  });
  it("reports an isolated step", () => {
    const c = valid();
    c.nodes.push(send("lonely"));
    const errors = validateCanvas(c).errors;
    expect(errors.find((x) => x.code === "unreachable")?.nodeId).toBe("lonely");
    expect(errors.find((x) => x.code === "unreachable")?.message).toMatch(/connect it or delete it/);
  });
  it("reports a dead end (a loop that never reaches End)", () => {
    const c = valid();
    // m2 -> w' -> m2' ... build a branch that goes round without End: not allowed anyway; use a step with no exit
    c.edges = c.edges.filter((x) => x.source !== "m2");
    const errors = validateCanvas(c).errors;
    expect(errors.find((x) => x.code === "missing_exit")?.nodeId).toBe("m2");
    expect(errors.find((x) => x.code === "missing_exit")?.message).toMatch(/connect it/);
  });
  it("reports a dead end beyond steps that are all connected", () => {
    // Wait -> Wait2 -> Wait (cycle) is a cycle; a reachable step that cannot reach End without a cycle needs a loop,
    // so check that the only route to End passing through a cycle is still reported as a loop.
    const c: Canvas = {
      nodes: [n("s", "start"), n("a", "wait", { minutes: 1 }), n("b", "wait", { minutes: 1 }), n("e", "end")],
      edges: [e("s", "a"), e("a", "b"), e("b", "a")],
    };
    expect(codes(c)).toEqual(expect.arrayContaining(["cycle", "unreachable"]));
  });
  it("reports a Branch with only one exit connected, naming the missing one", () => {
    const c = valid();
    c.edges = c.edges.filter((x) => !(x.source === "b" && x.sourceHandle === "no"));
    c.nodes = c.nodes.filter((x) => x.id !== "m2" && x.id !== "e2");
    c.edges = c.edges.filter((x) => x.source !== "m2");
    const err = validateCanvas(c).errors.find((x) => x.code === "missing_exit");
    expect(err?.nodeId).toBe("b");
    expect(err?.message).toContain('"no"');
  });
  it("reports two Start steps", () => {
    const c = valid();
    c.nodes.push(n("s2", "start"));
    c.edges.push(e("s2", "m1"));
    expect(codes(c)).toContain("multiple_starts");
  });
  it("reports no Start and no End", () => {
    expect(codes({ nodes: [], edges: [] })).toEqual(expect.arrayContaining(["no_start", "no_end"]));
  });
  it("reports a line into Start and a line out of End", () => {
    const c = valid();
    c.edges.push(e("m2", "s"), e("e1", "m1"));
    expect(codes(c)).toEqual(expect.arrayContaining(["into_start", "end_has_exit"]));
  });
  it("reports two lines from one exit", () => {
    const c = valid();
    c.edges.push(e("m1", "e1"));
    expect(codes(c)).toContain("exit_used_twice");
  });
  it("reports a Branch line that is neither yes nor no", () => {
    const c = valid();
    c.edges = c.edges.map((x) => (x.source === "b" && x.sourceHandle === "no" ? e("b", "m2") : x));
    expect(codes(c)).toEqual(expect.arrayContaining(["bad_exit", "missing_exit"]));
  });
  it("reports a Send with no subject or body", () => {
    const c = valid();
    c.nodes[1] = n("m1", "send", { subject: "  ", body: "" });
    expect(codes(c)).toEqual(expect.arrayContaining(["send_no_subject", "send_no_body"]));
    const empty = valid();
    empty.nodes[1] = n("m1", "send");
    expect(codes(empty)).toEqual(expect.arrayContaining(["send_no_subject", "send_no_body"]));
  });
  it("reports a Send that uses commitment_schedule, or an unknown placeholder", () => {
    const c = valid();
    c.nodes[1] = n("m1", "send", { subject: "Hi", body: "{{commitment_schedule}}" });
    const err = validateCanvas(c).errors.find((x) => x.code === "send_bad_placeholder");
    expect(err?.message).toMatch(/commitment_schedule/);
    c.nodes[1] = n("m1", "send", { subject: "Hi", body: "{{amount}}" });
    expect(validateCanvas(c).errors.find((x) => x.code === "send_bad_placeholder")?.message).toMatch(/amount/);
  });
  it("reports a Wait of 0, negative, fractional or missing minutes", () => {
    for (const minutes of [0, -5, 1.5, undefined]) {
      const c = valid();
      c.nodes[2] = n("w", "wait", { minutes });
      expect(codes(c)).toContain("wait_minutes");
    }
  });
  it("reports a Branch with no question or an unknown one", () => {
    const c = valid();
    c.nodes[3] = n("b", "branch");
    expect(codes(c)).toContain("branch_no_question");
    c.nodes[3] = n("b", "branch", { question: "is_tall" });
    expect(codes(c)).toContain("branch_unknown_question");
  });
  it("reports unknown step types and lines to nowhere", () => {
    const c = valid();
    c.nodes.push(n("x", "teleport"));
    c.edges.push(e("m1", "nope"));
    expect(codes(c)).toEqual(expect.arrayContaining(["unknown_type", "dangling_edge"]));
  });
  it("gives every problem a readable message", () => {
    const c: Canvas = { nodes: [n("s", "start"), n("m", "send"), n("w", "wait"), n("b", "branch")], edges: [] };
    for (const err of validateCanvas(c).errors) expect(err.message.length).toBeGreaterThan(10);
  });
});

describe("toGraph", () => {
  it("builds one line per exit, both Branch exits, and one Start", () => {
    const g = toGraph(valid());
    const starts = Object.values(g.steps).filter((s) => s.type === "start");
    expect(starts).toHaveLength(1);
    expect(g.edges.s).toEqual({ next: "m1" });
    expect(g.edges.m1).toEqual({ next: "w" });
    expect(g.edges.b).toEqual({ yes: "e1", no: "m2" });
    expect(g.edges.e1).toBeUndefined();
    for (const [id, step] of Object.entries(g.steps)) {
      if (step.type === "end") expect(g.edges[id]).toBeUndefined();
      else if (step.type === "branch") expect(Object.keys(g.edges[id]).sort()).toEqual(["no", "yes"]);
      else expect(Object.keys(g.edges[id])).toEqual(["next"]);
    }
    expect(g.steps.w).toEqual({ type: "wait", minutes: 60 });
    expect(g.steps.b).toEqual({ type: "branch", question: "replied" });
    expect(g.steps.m1).toMatchObject({ type: "send", subject: "Reminder" });
  });
  it("refuses a canvas that does not validate", () => {
    const c = valid();
    c.edges.pop();
    expect(() => toGraph(c)).toThrow();
  });
});

describe("canTransition", () => {
  it("goes draft -> live -> stopped and never back", () => {
    expect(canTransition("draft", "activate")).toBe(true);
    expect(canTransition("live", "activate")).toBe(false);
    expect(canTransition("stopped", "activate")).toBe(false);
    expect(canTransition("live", "stop")).toBe(true);
    expect(canTransition("draft", "stop")).toBe(false);
    expect(canTransition("stopped", "stop")).toBe(false);
  });
  it("only lets a draft be edited", () => {
    expect(canTransition("draft", "edit")).toBe(true);
    expect(canTransition("live", "edit")).toBe(false);
    expect(canTransition("stopped", "edit")).toBe(false);
  });
});
