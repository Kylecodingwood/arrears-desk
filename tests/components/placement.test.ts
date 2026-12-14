import { describe, expect, it } from "vitest";

import { NODE_HEIGHT, NODE_WIDTH, nextStepPosition } from "@/components/automations/placement";

type P = { position: { x: number; y: number } };
const overlap = (a: P, b: P) =>
  Math.abs(a.position.x - b.position.x) < NODE_WIDTH && Math.abs(a.position.y - b.position.y) < NODE_HEIGHT;

describe("nextStepPosition (B5: clicked steps must not stack)", () => {
  it("puts a new step below the last node", () => {
    const at = nextStepPosition([{ position: { x: 0, y: 120 } }, { position: { x: 700, y: 120 } }]);
    expect(at.x).toBe(700);
    expect(at.y).toBeGreaterThanOrEqual(120 + NODE_HEIGHT);
  });

  it("adding several steps in a row never overlaps any node", () => {
    const nodes: P[] = [{ position: { x: 0, y: 120 } }, { position: { x: 700, y: 120 } }];
    for (let i = 0; i < 6; i++) nodes.push({ position: nextStepPosition(nodes) });
    for (let i = 0; i < nodes.length; i++)
      for (let j = i + 1; j < nodes.length; j++) expect(overlap(nodes[i], nodes[j])).toBe(false);
  });

  it("skips past a node already sitting where the new one would go", () => {
    const nodes: P[] = [{ position: { x: 0, y: 0 } }, { position: { x: 0, y: 90 } }, { position: { x: 0, y: -100 } }];
    const at = nextStepPosition(nodes);
    for (const n of nodes) expect(overlap(n, { position: at })).toBe(false);
  });

  it("respects measured sizes", () => {
    const at = nextStepPosition([{ position: { x: 0, y: 0 }, measured: { width: 208, height: 200 } } as P]);
    expect(at.y).toBeGreaterThanOrEqual(200);
  });

  it("an empty canvas gets the origin", () => {
    expect(nextStepPosition([])).toEqual({ x: 0, y: 0 });
  });
});
