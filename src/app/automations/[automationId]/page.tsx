import Link from "next/link";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { FlowEditor } from "@/components/automations/flow-editor";
import { EnrollmentActions } from "@/components/automations/enrollment-actions";
import { enrollmentReason } from "@/components/automations/enrollment-text";
import { JoinDialog, type JoinClient } from "@/components/automations/join-dialog";
import { formatDateTime } from "@/components/owners/format";
import { Badge } from "@/components/ui/badge";
import { describeStep } from "@/domain/canvas";
import { getAutomation } from "@/services/automation";
import { listMessageTemplates } from "@/services/messaging";
import { listOwners } from "@/services/owners";
import { cancelEnrollmentAction, retryEnrollmentAction, skipStepAction } from "./actions";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ automationId: string }> }) {
  const { automationId } = await params;
  const id = Number.parseInt(automationId, 10);
  if (!Number.isInteger(id) || String(id) !== automationId) notFound();
  const result = await getAutomation({ automationId: id });
  if (!result.ok) notFound();
  const { automation, enrollments } = result.value;
  const owners = await listOwners({ sort: "name" });
  const templates = await listMessageTemplates();

  const byClient = new Map<number, JoinClient>();
  for (const o of owners.ok ? owners.value : []) {
    for (const u of o.units) {
      const c = byClient.get(u.clientId) ?? { id: u.clientId, name: u.clientName, owners: [] };
      const entry = c.owners.find((x) => x.id === o.ownerId);
      if (entry) entry.units += `, ${u.developmentName} ${u.unitRef}`;
      else c.owners.push({ id: o.ownerId, name: o.name, units: `${u.developmentName} ${u.unitRef}` });
      byClient.set(u.clientId, c);
    }
  }
  const joinClients = [...byClient.values()].sort((a, b) => a.name.localeCompare(b.name));
  const steps = automation.graph?.steps ?? {};

  return (
    <>
      <PageHeader title={automation.name} description="Automation canvas" actions={<Link className="text-sm underline" href="/automations">All automations</Link>} />
      <div className="flex flex-1 flex-col">
        <div className="h-[70vh] min-h-96 border-b">
          <FlowEditor
            key={`${automation.id}-${automation.status}`}
            automationId={automation.id}
            initialName={automation.name}
            status={automation.status}
            canvas={automation.canvas}
            validation={automation.validation}
            owners={(owners.ok ? owners.value : []).map((o) => ({ id: o.ownerId, name: o.name }))}
            templates={templates}
          />
        </div>
        <section className="p-6">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Owners in this automation</h2>
            {automation.status === "live" && <JoinDialog automationId={automation.id} clients={joinClients} />}
          </div>
          {enrollments.length === 0 ? (
            <p className="text-sm text-muted-foreground">No one has been started on this automation yet.</p>
          ) : (
            <ul className="divide-y text-sm">
              {enrollments.map((e) => {
                const reason = enrollmentReason({ ...e, waitUntil: null });
                return (
                  <li key={e.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                    <div className="flex flex-col gap-0.5">
                      <div className="flex items-center gap-2">
                        <Link className="underline" href={`/owners/${e.ownerId}`}>{e.ownerName}</Link>
                        <span className="text-muted-foreground">{e.clientName}</span>
                        <Badge variant={e.status === "failed" ? "destructive" : "secondary"}>{e.status}</Badge>
                      </div>
                      <span className="text-muted-foreground">
                        At: {describeStep(steps[e.currentStepId])}
                        {e.status === "running" && !e.deferCode && e.nextRunAt ? ` (next check ${formatDateTime(e.nextRunAt)})` : ""}
                      </span>
                      {reason && <span>{reason}</span>}
                    </div>
                    <EnrollmentActions
                      status={e.status}
                      retry={retryEnrollmentAction.bind(null, automation.id, e.id)}
                      skip={skipStepAction.bind(null, automation.id, e.id)}
                      cancel={cancelEnrollmentAction.bind(null, automation.id, e.id)}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
