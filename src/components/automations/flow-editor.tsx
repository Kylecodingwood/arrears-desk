"use client";

import {
  addEdge, Background, Controls, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider, useEdgesState,
  useNodesState, useReactFlow, type Connection, type Edge, type Node, type NodeProps,
} from "@xyflow/react";
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState, type DragEvent } from "react";

import {
  activateAction, copyAsDraftAction, previewTemplateAction, saveDraftAction, stopAction,
} from "@/app/automations/[automationId]/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { nextStepPosition } from "@/components/automations/placement";
import { BRANCH_QUESTION_LABELS, BRANCH_QUESTIONS, type Canvas, type CanvasValidation } from "@/domain/canvas";

type StepData = { label?: string; subject?: string; body?: string; minutes?: number; question?: string; problem?: boolean };
type StepNode = Node<StepData>;

const TITLES: Record<string, string> = { start: "Start", send: "Send email", wait: "Wait", branch: "Branch", end: "End" };
const NEW_STEPS = ["send", "wait", "branch", "end"] as const;
const DRAG_TYPE = "application/arrears-desk-step";

function summaryOf(type: string, data: StepData): string {
  if (type === "send") return data.subject?.trim() || "No subject yet";
  if (type === "wait") return data.minutes ? `${data.minutes} minute${data.minutes === 1 ? "" : "s"}` : "Set the minutes";
  if (type === "branch") return BRANCH_QUESTION_LABELS[data.question as keyof typeof BRANCH_QUESTION_LABELS] ?? "Pick a question";
  return "";
}

function StepCard({ type, data, selected }: { type: string; data: StepData; selected?: boolean }) {
  const ring = data.problem ? "border-destructive" : selected ? "border-primary" : "border-border";
  return (
    <div className={`w-52 rounded-lg border-2 bg-card px-3 py-2 text-sm shadow-sm ${ring}`}>
      <div className="font-medium">{TITLES[type] ?? type}</div>
      {summaryOf(type, data) && <div className="truncate text-xs text-muted-foreground">{summaryOf(type, data)}</div>}
    </div>
  );
}

const StartNode = ({ data, selected }: NodeProps<StepNode>) => (
  <>
    <StepCard type="start" data={data} selected={selected} />
    <Handle type="source" position={Position.Right} />
  </>
);
const EndNode = ({ data, selected }: NodeProps<StepNode>) => (
  <>
    <Handle type="target" position={Position.Left} />
    <StepCard type="end" data={data} selected={selected} />
  </>
);
const LinearNode = (type: "send" | "wait") =>
  function Linear({ data, selected }: NodeProps<StepNode>) {
    return (
      <>
        <Handle type="target" position={Position.Left} />
        <StepCard type={type} data={data} selected={selected} />
        <Handle type="source" position={Position.Right} />
      </>
    );
  };
const BranchNode = ({ data, selected }: NodeProps<StepNode>) => (
  <>
    <Handle type="target" position={Position.Left} />
    <StepCard type="branch" data={data} selected={selected} />
    <Handle id="yes" type="source" position={Position.Right} style={{ top: "30%" }} />
    <span className="absolute -right-8 top-[14%] text-xs text-muted-foreground">yes</span>
    <Handle id="no" type="source" position={Position.Right} style={{ top: "75%" }} />
    <span className="absolute -right-6 top-[62%] text-xs text-muted-foreground">no</span>
  </>
);

const nodeTypes = { start: StartNode, end: EndNode, send: LinearNode("send"), wait: LinearNode("wait"), branch: BranchNode };

export type OwnerChoice = { id: number; name: string };
export type TemplateChoice = { key: string; subject: string; body: string };

type Props = {
  automationId: number;
  initialName: string;
  status: "draft" | "live" | "stopped";
  canvas: Canvas;
  validation: CanvasValidation | null;
  owners: OwnerChoice[];
  templates: TemplateChoice[];
};

export function FlowEditor(props: Props) {
  return (
    <ReactFlowProvider>
      <Editor {...props} />
    </ReactFlowProvider>
  );
}

function Editor({ automationId, initialName, status, canvas, validation: initialValidation, owners, templates }: Props) {
  const router = useRouter();
  const readOnly = status !== "draft";
  const { screenToFlowPosition } = useReactFlow();
  const [nodes, setNodes, onNodesChange] = useNodesState<StepNode>(canvas.nodes as unknown as StepNode[]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(
    canvas.edges.map((e, i) => ({ id: e.id ?? `e${i}`, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? null, markerEnd: { type: MarkerType.ArrowClosed } })),
  );
  const [name, setName] = useState(initialName);
  const [validation, setValidation] = useState<CanvasValidation | null>(initialValidation);
  const [message, setMessage] = useState<{ kind: "error" | "notice"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewOwner, setPreviewOwner] = useState("");
  const [preview, setPreview] = useState<{ subject: string; body: string; missingVars: string[] } | null>(null);

  const touch = () => setDirty(true);

  const problemIds = useMemo(() => new Set((validation?.errors ?? []).map((e) => e.nodeId).filter(Boolean) as string[]), [validation]);
  const shownNodes = useMemo(
    () => nodes.map((n) => ({ ...n, draggable: !readOnly, deletable: !readOnly && n.type !== "start", data: { ...n.data, problem: problemIds.has(n.id) } })),
    [nodes, problemIds, readOnly],
  );
  const selected = nodes.find((n) => n.id === selectedId) ?? null;

  const addStep = useCallback(
    (type: string, at?: { x: number; y: number }) => {
      const id = `${type}-${crypto.randomUUID().slice(0, 8)}`;
      const data: StepData = type === "wait" ? { minutes: 60 } : type === "branch" ? { question: "replied" } : type === "send" ? { subject: "", body: "" } : {};
      setNodes((all) => [...all, { id, type, position: at ?? nextStepPosition(all), data }]);
      setSelectedId(id);
      touch();
    },
    [setNodes],
  );

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    const type = event.dataTransfer.getData(DRAG_TYPE);
    if (type) addStep(type, screenToFlowPosition({ x: event.clientX, y: event.clientY }));
  };

  // One line out of each exit: a new line replaces the old one from the same exit.
  const onConnect = useCallback(
    (c: Connection) => {
      setEdges((all) =>
        addEdge(
          { ...c, markerEnd: { type: MarkerType.ArrowClosed } },
          all.filter((e) => !(e.source === c.source && (e.sourceHandle ?? null) === (c.sourceHandle ?? null))),
        ),
      );
      touch();
    },
    [setEdges],
  );

  const patch = (id: string, change: Partial<StepData>) => {
    setNodes((all) => all.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...change } } : n)));
    setPreview(null);
    touch();
  };

  const currentCanvas = (): Canvas => ({
    nodes: nodes.map((n) => {
      const { problem: _problem, ...data } = n.data;
      return { id: n.id, type: n.type ?? "", position: n.position, data };
    }),
    edges: edges.map((e) => ({ id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? null })),
  });

  const save = async (): Promise<boolean> => {
    const result = await saveDraftAction(automationId, name, JSON.stringify(currentCanvas()));
    if (!result.ok) {
      setMessage({ kind: "error", text: result.message });
      return false;
    }
    setValidation(result.value.validation);
    setDirty(false);
    setMessage({ kind: "notice", text: result.value.validation.ok ? "Saved. No problems found." : "Saved. Fix the problems listed before turning it on." });
    return true;
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const onActivate = () =>
    run(async () => {
      if (dirty && !(await save())) return;
      const result = await activateAction(automationId);
      if (!result.ok) {
        const detail = result.detail as CanvasValidation | undefined;
        if (detail?.errors) setValidation(detail);
        setMessage({ kind: "error", text: result.message });
        return;
      }
      router.refresh();
    });

  const onStop = () =>
    run(async () => {
      if (!window.confirm("Stop this automation? Everyone still in it is taken out, and it cannot be turned on again.")) return;
      const result = await stopAction(automationId);
      if (!result.ok) setMessage({ kind: "error", text: result.message });
      else router.refresh();
    });

  const onCopy = () =>
    run(async () => {
      const copyName = window.prompt("Name for the copy", `${name} (copy)`);
      if (!copyName) return;
      const result = await copyAsDraftAction(automationId, copyName);
      if (!result.ok) setMessage({ kind: "error", text: result.message });
      else router.push(`/automations/${result.value.automationId}`);
    });

  const onPreview = () =>
    run(async () => {
      if (!selected) return;
      const result = await previewTemplateAction(selected.data.subject ?? "", selected.data.body ?? "", previewOwner ? Number.parseInt(previewOwner, 10) : undefined);
      if (!result.ok) {
        setPreview(null);
        setMessage({ kind: "error", text: result.message });
      } else {
        setPreview(result.value);
        setMessage(null);
      }
    });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b p-3">
        <Input
          value={name}
          disabled={readOnly}
          onChange={(e) => { setName(e.target.value); touch(); }}
          className="w-64"
          aria-label="Automation name"
        />
        <Badge variant={status === "live" ? "default" : "secondary"}>{status}</Badge>
        {readOnly ? (
          <>
            {status === "live" && <Button variant="outline" disabled={busy} onClick={onStop}>Stop</Button>}
            <Button variant="outline" disabled={busy} onClick={onCopy}>Copy as draft</Button>
            <span className="text-sm text-muted-foreground">The canvas cannot be changed once an automation is on.</span>
          </>
        ) : (
          <>
            <Button disabled={busy || !dirty} onClick={() => run(async () => void (await save()))}>Save</Button>
            <Button variant="outline" disabled={busy} onClick={onActivate}>Turn on</Button>
            <span className="text-sm text-muted-foreground">{dirty ? "Unsaved changes" : "Saved"}</span>
          </>
        )}
        {message && (
          <span role={message.kind === "error" ? "alert" : "status"} className={`text-sm ${message.kind === "error" ? "text-destructive" : "text-muted-foreground"}`}>
            {message.text}
          </span>
        )}
      </div>
      <div className="flex min-h-0 flex-1">
        {!readOnly && (
          <aside className="flex w-44 shrink-0 flex-col gap-2 border-r p-3">
            <p className="text-xs text-muted-foreground">Drag a step onto the canvas, or click it to add.</p>
            {NEW_STEPS.map((type) => (
              <button
                key={type}
                type="button"
                draggable
                onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, type); e.dataTransfer.effectAllowed = "move"; }}
                onClick={() => addStep(type)}
                className="cursor-grab rounded-md border bg-card px-3 py-2 text-left text-sm hover:bg-accent"
              >
                {TITLES[type]}
              </button>
            ))}
          </aside>
        )}
        <div className="relative min-w-0 flex-1" onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }} onDrop={readOnly ? undefined : onDrop}>
          <ReactFlow
            nodes={shownNodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={(c) => { onNodesChange(c); if (!readOnly && c.some((x) => x.type !== "select" && x.type !== "dimensions")) touch(); }}
            onEdgesChange={(c) => { onEdgesChange(c); if (!readOnly && c.some((x) => x.type !== "select")) touch(); }}
            onConnect={onConnect}
            onNodeClick={(_, n) => { setSelectedId(n.id); setPreview(null); }}
            onPaneClick={() => setSelectedId(null)}
            nodesConnectable={!readOnly}
            elementsSelectable
            fitView
            attributionPosition="top-right"
          >
            <Background gap={20} />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
        <aside className="flex w-80 shrink-0 flex-col gap-4 overflow-y-auto border-l p-3 text-sm">
          {selected && (selected.type === "send" || selected.type === "wait" || selected.type === "branch") && (
            <section className="flex flex-col gap-2">
              <h2 className="font-semibold">{TITLES[selected.type]}</h2>
              {selected.type === "send" && (
                <>
                  {!readOnly && (
                    <select
                      className="h-9 rounded-md border bg-transparent px-2"
                      value=""
                      onChange={(e) => {
                        const tpl = templates.find((x) => x.key === e.target.value);
                        if (tpl) patch(selected.id, { subject: tpl.subject, body: tpl.body });
                      }}
                      aria-label="Start from a template"
                    >
                      <option value="">Start from a template...</option>
                      {templates.map((t) => <option key={t.key} value={t.key}>{t.key}</option>)}
                    </select>
                  )}
                  <Input value={selected.data.subject ?? ""} disabled={readOnly} placeholder="Subject" onChange={(e) => patch(selected.id, { subject: e.target.value })} />
                  <Textarea value={selected.data.body ?? ""} disabled={readOnly} rows={10} placeholder="Message" onChange={(e) => patch(selected.id, { body: e.target.value })} />
                  <div className="flex gap-2">
                    <select className="h-9 min-w-0 flex-1 rounded-md border bg-transparent px-2" value={previewOwner} onChange={(e) => { setPreviewOwner(e.target.value); setPreview(null); }} aria-label="Preview with owner">
                      <option value="">Preview with owner...</option>
                      {owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                    </select>
                    <Button variant="outline" disabled={busy || !previewOwner} onClick={onPreview}>Preview</Button>
                  </div>
                  {preview && (
                    <div className="rounded-md border bg-muted/40 p-2">
                      {preview.missingVars.length > 0 && <p className="text-destructive">No value for: {preview.missingVars.join(", ")}</p>}
                      <p className="font-medium">{preview.subject}</p>
                      <p className="whitespace-pre-wrap">{preview.body}</p>
                    </div>
                  )}
                </>
              )}
              {selected.type === "wait" && (
                <label className="flex flex-col gap-1">
                  Minutes to wait
                  <Input type="number" min={1} value={selected.data.minutes ?? ""} disabled={readOnly} onChange={(e) => patch(selected.id, { minutes: e.target.value === "" ? undefined : Number.parseInt(e.target.value, 10) })} />
                </label>
              )}
              {selected.type === "branch" && (
                <label className="flex flex-col gap-1">
                  Question
                  <select className="h-9 rounded-md border bg-transparent px-2" value={selected.data.question ?? ""} disabled={readOnly} onChange={(e) => patch(selected.id, { question: e.target.value })}>
                    <option value="">Pick a question...</option>
                    {BRANCH_QUESTIONS.map((q) => <option key={q} value={q}>{BRANCH_QUESTION_LABELS[q]}</option>)}
                  </select>
                </label>
              )}
            </section>
          )}
          <section>
            <h2 className="font-semibold">Checks</h2>
            {!validation ? (
              <p className="text-muted-foreground">Not checked yet. Save to check.</p>
            ) : validation.ok ? (
              <p className="text-muted-foreground">No problems. This can be turned on.</p>
            ) : (
              <ul className="mt-1 list-disc space-y-1 pl-4">
                {validation.errors.map((e, i) => (
                  <li key={i}>
                    {e.nodeId ? <button type="button" className="text-left underline" onClick={() => setSelectedId(e.nodeId ?? null)}>{e.message}</button> : e.message}
                  </li>
                ))}
              </ul>
            )}
            {dirty && <p className="mt-1 text-xs text-muted-foreground">These checks are from the last save.</p>}
          </section>
        </aside>
      </div>
    </div>
  );
}
