// The automation canvas (pure): what a draft may contain, whether it can go
// live, and the normalised graph a live automation runs from. The database no
// longer stores steps and edges as rows, so every shape rule lives here.

import { automationTemplateErrors } from "./templates";

export const NODE_TYPES = ["start", "send", "wait", "branch", "end"] as const;
export type NodeType = (typeof NODE_TYPES)[number];

export const BRANCH_QUESTIONS = ["replied", "has_commitment", "balance_over_1000"] as const;
export type BranchQuestion = (typeof BRANCH_QUESTIONS)[number];

export const BRANCH_QUESTION_LABELS: Record<BranchQuestion, string> = {
  replied: "Has replied?",
  has_commitment: "Has a commitment?",
  balance_over_1000: "Balance over €1,000?",
};

export type Exit = "next" | "yes" | "no";

/** A React Flow canvas as saved. A draft may be incomplete or wrong, so every field is loose. */
export type CanvasNode = {
  id: string;
  type: string;
  position?: { x: number; y: number };
  data?: { label?: string; subject?: string; body?: string; minutes?: number; question?: string };
};
export type CanvasEdge = {
  id?: string;
  source: string;
  target: string;
  /** Branch exits: "yes" or "no". Other nodes have one exit and leave this empty. */
  sourceHandle?: string | null;
};
export type Canvas = { nodes: CanvasNode[]; edges: CanvasEdge[] };

export type CanvasProblem = {
  code: string;
  /** What to fix, in words staff can act on. */
  message: string;
  /** The node to highlight, when the problem is about one. */
  nodeId?: string;
};
export type CanvasValidation = { ok: boolean; errors: CanvasProblem[] };

export type StepConfig =
  | { type: "start" }
  | { type: "end" }
  | { type: "send"; subject: string; body: string }
  | { type: "wait"; minutes: number }
  | { type: "branch"; question: BranchQuestion };
export type Graph = {
  steps: Record<string, StepConfig>;
  edges: Record<string, Partial<Record<Exit, string>>>;
};

const isNodeType = (type: string): type is NodeType => (NODE_TYPES as readonly string[]).includes(type);
const isQuestion = (q: unknown): q is BranchQuestion => (BRANCH_QUESTIONS as readonly string[]).includes(q as string);

const TYPE_NAMES: Record<NodeType, string> = { start: "Start", send: "Send email", wait: "Wait", branch: "Branch", end: "End" };

function nodeName(node: CanvasNode): string {
  const type = isNodeType(node.type) ? TYPE_NAMES[node.type] : `Step of unknown type "${node.type}"`;
  const label = node.data?.label?.trim();
  return label ? `${type} "${label}"` : `${type} (${node.id})`;
}

/** The exit an edge leaves from, or null when it is not a valid exit for that node. */
function exitOf(node: CanvasNode, edge: CanvasEdge): Exit | null {
  if (node.type === "branch") return edge.sourceHandle === "yes" || edge.sourceHandle === "no" ? edge.sourceHandle : null;
  return "next";
}

/** UC: every problem that stops a canvas going live, all at once. A draft can still be saved with problems. */
export function validateCanvas(canvas: Canvas): CanvasValidation {
  const errors: CanvasProblem[] = [];
  const problem = (code: string, message: string, nodeId?: string) => errors.push({ code, message, nodeId });

  const nodes = new Map<string, CanvasNode>();
  for (const node of canvas.nodes) {
    if (nodes.has(node.id)) problem("duplicate_node", `Two steps share the id ${node.id}; delete one of them`, node.id);
    nodes.set(node.id, node);
    if (!isNodeType(node.type)) problem("unknown_type", `${nodeName(node)} is not a step ArrearsDesk knows; delete it`, node.id);
  }

  const starts = canvas.nodes.filter((n) => n.type === "start");
  if (starts.length === 0) problem("no_start", "The flow has no Start; add one");
  for (const extra of starts.slice(1)) {
    problem("multiple_starts", `The flow has ${starts.length} Start steps; delete all but one`, extra.id);
  }
  if (!canvas.nodes.some((n) => n.type === "end")) problem("no_end", "The flow has no End; add one");

  // Edges: usable ones go into `out`; the rest are reported.
  const out = new Map<string, Map<Exit, string>>();
  for (const node of nodes.values()) out.set(node.id, new Map());
  for (const edge of canvas.edges) {
    const from = nodes.get(edge.source);
    const to = nodes.get(edge.target);
    if (!from || !to) {
      problem("dangling_edge", "A line connects to a step that no longer exists; delete the line");
      continue;
    }
    if (from.type === "end") {
      problem("end_has_exit", `${nodeName(from)} is the end of the flow, so a line cannot leave it; delete the line`, from.id);
      continue;
    }
    if (edge.source === edge.target) {
      problem("self_loop", `${nodeName(from)} is connected to itself; delete the line`, from.id);
      continue;
    }
    if (to.type === "start") {
      problem("into_start", `A line goes back into ${nodeName(to)}; delete it, nothing may lead into Start`, to.id);
      continue;
    }
    const exit = exitOf(from, edge);
    if (exit === null) {
      problem("bad_exit", `${nodeName(from)} has a line that is neither its "yes" nor its "no" exit; reconnect it from one of them`, from.id);
      continue;
    }
    const exits = out.get(from.id)!;
    if (exits.has(exit)) {
      const which = from.type === "branch" ? `its "${exit}" exit` : "its exit";
      problem("exit_used_twice", `${nodeName(from)} has more than one line from ${which}; keep one`, from.id);
      continue;
    }
    exits.set(exit, edge.target);
  }

  // Every step has the right exits connected.
  const missingExit = new Set<string>();
  for (const node of nodes.values()) {
    if (!isNodeType(node.type) || node.type === "end") continue;
    const exits = out.get(node.id)!;
    const required: Exit[] = node.type === "branch" ? ["yes", "no"] : ["next"];
    for (const exit of required) {
      if (exits.has(exit)) continue;
      missingExit.add(node.id);
      if (node.type === "branch") problem("missing_exit", `${nodeName(node)}: the "${exit}" exit is not connected; connect it to a step or an End`, node.id);
      else if (node.type === "start") problem("missing_exit", "Start is not connected to any step; draw a line from it", node.id);
      else problem("missing_exit", `${nodeName(node)} has no line out; connect it to the next step or an End`, node.id);
    }
  }

  // Step contents.
  for (const node of nodes.values()) {
    const data = node.data ?? {};
    if (node.type === "send") {
      const subject = (data.subject ?? "").trim();
      const body = (data.body ?? "").trim();
      if (!subject) problem("send_no_subject", `${nodeName(node)} needs a subject`, node.id);
      if (!body) problem("send_no_body", `${nodeName(node)} needs a message body`, node.id);
      for (const message of automationTemplateErrors({ subject, body })) {
        problem("send_bad_placeholder", `${nodeName(node)}: ${message}`, node.id);
      }
    } else if (node.type === "wait") {
      if (!Number.isInteger(data.minutes) || (data.minutes as number) <= 0) {
        problem("wait_minutes", `${nodeName(node)} needs a whole number of minutes greater than 0`, node.id);
      }
    } else if (node.type === "branch") {
      if (data.question === undefined || data.question === "") {
        problem("branch_no_question", `${nodeName(node)} has no question chosen; pick one`, node.id);
      } else if (!isQuestion(data.question)) {
        problem("branch_unknown_question", `${nodeName(node)} asks "${data.question}", which is not one of the three questions; pick one of them`, node.id);
      }
    }
  }

  // Reachability from Start.
  const next = (id: string): string[] => [...(out.get(id)?.values() ?? [])];
  const reachable = new Set<string>();
  const startId = starts[0]?.id;
  if (startId !== undefined) {
    const stack = [startId];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (reachable.has(id)) continue;
      reachable.add(id);
      stack.push(...next(id));
    }
  }
  if (startId !== undefined) {
    for (const node of nodes.values()) {
      if (!reachable.has(node.id) && node.type !== "start") {
        problem("unreachable", `${nodeName(node)} is not connected to the flow from Start; connect it or delete it`, node.id);
      }
    }
  }

  // Cycles (a Wait in the loop does not make it fine): depth-first with colours.
  const inCycle = new Set<string>();
  const colour = new Map<string, 1 | 2>();
  const path: string[] = [];
  const visit = (id: string) => {
    colour.set(id, 1);
    path.push(id);
    for (const to of next(id)) {
      if (colour.get(to) === 1) {
        const loop = path.slice(path.indexOf(to));
        loop.forEach((n) => inCycle.add(n));
        problem(
          "cycle",
          `These steps form a loop: ${loop.map((n) => nodeName(nodes.get(n)!)).join(" -> ")} -> back to the start of the loop; delete one of the lines`,
          to,
        );
      } else if (!colour.has(to)) visit(to);
    }
    path.pop();
    colour.set(id, 2);
  };
  for (const node of nodes.values()) if (!colour.has(node.id)) visit(node.id);

  // Dead ends: reachable steps from which no End can be reached (and not already explained above).
  const reverse = new Map<string, string[]>();
  for (const [from, exits] of out) for (const to of exits.values()) reverse.set(to, [...(reverse.get(to) ?? []), from]);
  const reachesEnd = new Set<string>();
  const stack = canvas.nodes.filter((n) => n.type === "end").map((n) => n.id);
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (reachesEnd.has(id)) continue;
    reachesEnd.add(id);
    stack.push(...(reverse.get(id) ?? []));
  }
  for (const id of reachable) {
    if (reachesEnd.has(id) || missingExit.has(id) || inCycle.has(id)) continue;
    problem("dead_end", `${nodeName(nodes.get(id)!)} leads nowhere: no End can be reached from it; connect its exit towards an End`, id);
  }

  return { ok: errors.length === 0, errors };
}

/** The normalised graph a live automation runs from. Only a canvas that passes validateCanvas can be converted. */
export function toGraph(canvas: Canvas): Graph {
  const validation = validateCanvas(canvas);
  if (!validation.ok) throw new Error(`canvas is not valid: ${validation.errors[0].message}`);
  const steps: Graph["steps"] = {};
  const edges: Graph["edges"] = {};
  for (const node of canvas.nodes) {
    const data = node.data ?? {};
    switch (node.type as NodeType) {
      case "send":
        steps[node.id] = { type: "send", subject: (data.subject ?? "").trim(), body: (data.body ?? "").trim() };
        break;
      case "wait":
        steps[node.id] = { type: "wait", minutes: data.minutes as number };
        break;
      case "branch":
        steps[node.id] = { type: "branch", question: data.question as BranchQuestion };
        break;
      case "start":
        steps[node.id] = { type: "start" };
        break;
      case "end":
        steps[node.id] = { type: "end" };
        break;
    }
    if (node.type !== "end") edges[node.id] = {};
  }
  const byId = new Map(canvas.nodes.map((n) => [n.id, n]));
  for (const edge of canvas.edges) {
    const from = byId.get(edge.source)!;
    edges[edge.source][exitOf(from, edge)!] = edge.target;
  }
  return { steps, edges };
}

export type AutomationStatus = "draft" | "live" | "stopped";
export type AutomationAction = "activate" | "stop" | "edit";

/** draft -> live -> stopped; a stopped automation never comes back (copy it as a draft instead). Only a draft can be edited. */
export function canTransition(status: AutomationStatus, action: AutomationAction): boolean {
  switch (action) {
    case "activate":
    case "edit":
      return status === "draft";
    case "stop":
      return status === "live";
  }
}

/** A short description of one step, for showing where an enrollment is. */
export function describeStep(step: StepConfig | undefined): string {
  if (!step) return "Unknown step";
  switch (step.type) {
    case "start": return "Start";
    case "end": return "End";
    case "send": return step.subject ? `Send email: ${step.subject}` : "Send email";
    case "wait": return `Wait ${step.minutes} min`;
    case "branch": return `Branch: ${BRANCH_QUESTION_LABELS[step.question]}`;
  }
}
