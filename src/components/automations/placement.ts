// Where a step added by clicking (not dropping) goes on the canvas: just below
// the last node, moved further down until it covers no existing node.

type Point = { x: number; y: number };
type Placed = { position: Point; measured?: { width?: number; height?: number } };

/** A step card is `w-52` (208px) and about 56px tall; a little extra keeps a gap. */
export const NODE_WIDTH = 208;
export const NODE_HEIGHT = 64;
const GAP = 24;

const sizeOf = (n: Placed) => ({
  width: n.measured?.width ?? NODE_WIDTH,
  height: n.measured?.height ?? NODE_HEIGHT,
});

function overlaps(at: Point, n: Placed): boolean {
  const { width, height } = sizeOf(n);
  return (
    at.x < n.position.x + width + GAP &&
    at.x + NODE_WIDTH + GAP > n.position.x &&
    at.y < n.position.y + height + GAP &&
    at.y + NODE_HEIGHT + GAP > n.position.y
  );
}

export function nextStepPosition(nodes: readonly Placed[]): Point {
  const last = nodes.at(-1);
  if (!last) return { x: 0, y: 0 };
  const at = { x: last.position.x, y: last.position.y + sizeOf(last).height + GAP };
  // Each pass moves below one blocking node, so this ends within nodes.length passes.
  for (let i = 0; i <= nodes.length; i++) {
    const blocker = nodes.find((n) => overlaps(at, n));
    if (!blocker) break;
    at.y = blocker.position.y + sizeOf(blocker).height + GAP;
  }
  return at;
}
