import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { OwnerActionForm } from "@/components/owners/action-form";
import { AutoRefresh } from "@/components/owners/auto-refresh";
import { formatDateTime, formatDay } from "@/components/owners/format";
import { CommitmentForm, type CommitmentChoice } from "@/components/owners/commitment-form";
import { EnrollmentActions } from "@/components/automations/enrollment-actions";
import { enrollmentReason } from "@/components/automations/enrollment-text";
import { SendForm } from "@/components/owners/send-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { DueStatus } from "@/domain/balance";
import { describeStep } from "@/domain/canvas";
import { formatCents } from "@/domain/money";
import { getConversation, listMessageTemplates } from "@/services/messaging";
import type { CommitmentView } from "@/services/commitment";
import { getOwnerPage, type ReceivableView } from "@/services/owners";
import {
  cancelCommitmentAction, cancelEnrollmentAction, retryEnrollmentAction, skipStepAction, markPaidAction, pauseAutomationsAction, previewCommitmentAction, recordCommitmentAction, undoPaidAction, previewSendAction, resumeAutomationsAction, retryMessageAction, sendAction,
  setDisputedAction, setDoNotContactAction, updateContactAction,
} from "./actions";

export const dynamic = "force-dynamic";

const dueText = (d: DueStatus): string =>
  d.kind === "settled" ? "Settled" : d.kind === "overpaid" ? "Overpaid"
  : d.kind === "overdue" ? `${d.days} day${d.days === 1 ? "" : "s"} overdue` : `Due in ${d.days} day${d.days === 1 ? "" : "s"}`;

const SOURCE_TEXT: Record<string, string> = {
  manual: "Staff email", template: "Staff email (template)", automation: "Automated email",
  commitment_confirmation: "Commitment confirmation", reply: "Reply", unmatched_attach: "Reply (attached by staff)",
};

const FAILURE_TEXT: Record<string, string> = {
  permanent: "the provider refused the address or message",
  max_attempts: "all delivery attempts failed",
  retry_outside_window: "the retry fell outside the allowed sending hours",
  retry_window_expired: "the retry window passed",
};


function ReceivableRow({ ownerId, r }: { ownerId: number; r: ReceivableView }) {
  return (
    <TableRow>
      <TableCell>{r.demandRef}</TableCell>
      <TableCell>{r.demandType}</TableCell>
      <TableCell>{r.period ?? "-"}</TableCell>
      <TableCell>{formatDay(r.dueDate)}</TableCell>
      <TableCell>{formatCents(r.amountCents)}</TableCell>
      <TableCell>{formatCents(r.paidCents)}</TableCell>
      <TableCell>{formatCents(r.outstandingCents)}</TableCell>
      <TableCell className="whitespace-normal">
        {dueText(r.due)}
        {r.coveredByCommitmentId !== null && <div className="text-xs text-muted-foreground">Covered by a commitment</div>}
        {r.awaitingFileConfirmation && <div className="text-xs text-muted-foreground">Commitment completed, waiting for the accounts file to confirm payment</div>}
      </TableCell>
      <TableCell className="whitespace-normal">
        {r.disputed ? (
          <OwnerActionForm action={setDisputedAction.bind(null, ownerId, r.id, false)} className="flex flex-wrap items-center gap-2">
            <Badge variant="destructive">Disputed</Badge>
            <span className="text-xs text-muted-foreground">{r.disputedText}</span>
            <Button type="submit" size="sm" variant="outline">Clear</Button>
          </OwnerActionForm>
        ) : (
          <OwnerActionForm action={setDisputedAction.bind(null, ownerId, r.id, true)} className="flex flex-wrap items-center gap-2">
            <Input name="reason" placeholder="Reason" aria-label="Dispute reason" className="h-8 w-32" />
            <Button type="submit" size="sm" variant="outline">Dispute</Button>
          </OwnerActionForm>
        )}
      </TableCell>
    </TableRow>
  );
}

function ReceivableTable({ ownerId, rows }: { ownerId: number; rows: ReceivableView[] }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Demand</TableHead><TableHead>Type</TableHead><TableHead>Period</TableHead><TableHead>Due</TableHead>
          <TableHead>Amount</TableHead><TableHead>Paid</TableHead><TableHead>Outstanding</TableHead><TableHead>Status</TableHead>
          <TableHead>Dispute</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>{rows.map((r) => <ReceivableRow key={r.id} ownerId={ownerId} r={r} />)}</TableBody>
    </Table>
  );
}

export default async function Page({ params }: { params: Promise<{ ownerId: string }> }) {
  const { ownerId: rawId } = await params;
  if (!/^\d+$/.test(rawId)) notFound();
  const ownerId = Number.parseInt(rawId, 10);

  const page = await getOwnerPage({ ownerId });
  if (!page.ok) notFound();
  if ("redirectTo" in page.value) redirect(`/owners/${page.value.redirectTo}`);
  const { owner, badges, clients, endedUnits, timeline, enrollments, commitments } = page.value;
  const [conversation, templates] = await Promise.all([getConversation({ ownerId }), listMessageTemplates()]);
  const groups = conversation.ok ? conversation.value : [];
  const address = owner.address;
  const choices: CommitmentChoice[] = clients.map((c) => ({
    clientId: c.clientId,
    clientName: c.clientName,
    receivables: c.units.flatMap((u) =>
      u.receivables
        .filter((r) => r.outstandingCents > 0 && !r.disputed && r.coveredByCommitmentId === null)
        .map((r) => ({ id: r.id, label: `${r.demandRef} (${u.unitRef})`, outstandingCents: r.outstandingCents, dueDate: r.dueDate })),
    ),
  }));

  return (
    <>
      <AutoRefresh />
      <PageHeader title={owner.displayName} description={`Owner ${owner.id}`} actions={<Link className="text-sm underline" href="/owners">All owners</Link>} />
      <div className="flex flex-1 flex-col gap-6 p-6">
        <Card>
          <CardHeader>
            <CardTitle>{owner.displayName}</CardTitle>
            <div className="flex flex-wrap gap-1">
              {badges.length === 0 && <span className="text-sm text-muted-foreground">No flags</span>}
              {badges.map((b) => (
                <Badge key={b.kind} variant={b.kind === "dnc" || b.kind === "commitment_broken" ? "destructive" : "secondary"} title={b.detail}>
                  {b.label}{b.detail ? `: ${b.detail}` : ""}
                </Badge>
              ))}
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="flex flex-wrap gap-6">
              <OwnerActionForm action={updateContactAction.bind(null, owner.id)} className="flex flex-wrap items-center gap-2">
                <input type="hidden" name="field" value="email" />
                <label className="text-sm">Email <Input name="value" defaultValue={owner.email ?? owner.emailRaw ?? ""} className="ml-2 inline-flex w-60" /></label>
                <Button type="submit" size="sm" variant="outline">Save</Button>
                {owner.emailStatus !== "valid" && <span className="text-xs text-destructive">No usable email</span>}
              </OwnerActionForm>
              <OwnerActionForm action={updateContactAction.bind(null, owner.id)} className="flex flex-wrap items-center gap-2">
                <input type="hidden" name="field" value="phone" />
                <label className="text-sm">Phone <Input name="value" defaultValue={owner.phone ?? owner.phoneRaw ?? ""} className="ml-2 inline-flex w-44" /></label>
                <Button type="submit" size="sm" variant="outline">Save</Button>
              </OwnerActionForm>
            </div>
            <OwnerActionForm action={updateContactAction.bind(null, owner.id)} className="flex flex-wrap items-center gap-2">
              <input type="hidden" name="field" value="address" />
              <span className="text-sm">Address</span>
              <Input name="line1" defaultValue={address?.line1 ?? ""} placeholder="Line 1" aria-label="Address line 1" className="w-44" />
              <Input name="line2" defaultValue={address?.line2 ?? ""} placeholder="Line 2" aria-label="Address line 2" className="w-36" />
              <Input name="town" defaultValue={address?.town ?? ""} placeholder="Town" aria-label="Town" className="w-32" />
              <Input name="county" defaultValue={address?.county ?? ""} placeholder="County" aria-label="County" className="w-32" />
              <Input name="postcode" defaultValue={address?.postcode ?? ""} placeholder="Postcode" aria-label="Postcode" className="w-28" />
              <Button type="submit" size="sm" variant="outline">Save</Button>
            </OwnerActionForm>
            <div className="flex flex-wrap items-start gap-6">
              {owner.dnc ? (
                <OwnerActionForm action={setDoNotContactAction.bind(null, owner.id, false)} className="flex items-center gap-2">
                  <Button type="submit" size="sm" variant="outline">Clear do not contact</Button>
                </OwnerActionForm>
              ) : (
                <OwnerActionForm action={setDoNotContactAction.bind(null, owner.id, true)} className="flex flex-wrap items-center gap-2">
                  <Input name="reason" placeholder="Reason" aria-label="Do not contact reason" className="w-48" />
                  <Button type="submit" size="sm" variant="outline">Set do not contact</Button>
                </OwnerActionForm>
              )}
              {owner.automationPaused || owner.stoppedByReplyAt ? (
                <OwnerActionForm action={resumeAutomationsAction.bind(null, owner.id)} className="flex items-center gap-2">
                  <Button type="submit" size="sm" variant="outline">Resume automation</Button>
                </OwnerActionForm>
              ) : (
                <OwnerActionForm action={pauseAutomationsAction.bind(null, owner.id)} className="flex flex-wrap items-center gap-2">
                  <Input name="reason" placeholder="Reason" aria-label="Pause reason" className="w-48" />
                  <Button type="submit" size="sm" variant="outline">Pause automation</Button>
                </OwnerActionForm>
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Balance by client</CardTitle></CardHeader>
          <CardContent className="flex flex-col gap-6">
            {clients.length === 0 && <p className="text-sm text-muted-foreground">This owner holds no current unit.</p>}
            {clients.map((c) => (
              <section key={c.clientId} className="flex flex-col gap-2">
                <h3 className="font-medium">
                  {c.clientName}: {formatCents(c.balanceCents)}
                  <span className="ml-2 text-sm font-normal text-muted-foreground">chaseable now {formatCents(c.chaseableCents)}</span>
                  {c.archivedCents !== 0 && <span className="ml-2 text-sm font-normal text-muted-foreground">archived units {formatCents(c.archivedCents)} (not in balance)</span>}
                </h3>
                {[...c.units, ...c.archivedUnits].map((u) => (
                  <div key={u.unitId}>
                    <p className="mb-1 text-sm text-muted-foreground">
                      {u.developmentName}, unit {u.unitRef}{u.block ? ` (${u.block})` : ""}
                      {u.isSold && " , sold"}
                      {u.coOwners.length > 0 && <> , with {u.coOwners.map((o, i) => <span key={o.ownerId}>{i > 0 && ", "}<Link className="underline" href={`/owners/${o.ownerId}`}>{o.name}</Link></span>)}</>}
                    </p>
                    {u.receivables.length === 0 ? <p className="text-sm text-muted-foreground">No receivables.</p> : <ReceivableTable ownerId={owner.id} rows={u.receivables} />}
                  </div>
                ))}
              </section>
            ))}
            {endedUnits.length > 0 && (
              <section>
                <h3 className="font-medium">Units no longer held (not in any balance)</h3>
                {endedUnits.map((u) => (
                  <p key={u.unitId} className="text-sm text-muted-foreground">{u.clientName}, {u.developmentName}, unit {u.unitRef}{u.endedAt ? `, until ${formatDateTime(u.endedAt)}` : ""}</p>
                ))}
              </section>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Conversation</CardTitle></CardHeader>
          <CardContent className="flex flex-col gap-6">
            {!conversation.ok && <p className="text-sm text-destructive">{conversation.message}</p>}
            {groups.length === 0 && <p className="text-sm text-muted-foreground">No messages yet.</p>}
            {groups.map((g) => (
              <section key={g.clientId ?? "none"} className="flex flex-col gap-3">
                <h3 className="font-medium">{g.clientName ?? "Replies not tied to an email"}</h3>
                {g.messages.map((m) => (
                  <div key={m.id} className="flex flex-col gap-2">
                    <Bubble m={m} ownerId={owner.id} />
                    {m.replies.map((rep) => <Bubble key={rep.id} m={{ ...rep, attempts: 0 }} ownerId={owner.id} />)}
                  </div>
                ))}
              </section>
            ))}
            <div className="border-t pt-4">
              <h3 className="mb-2 font-medium">Write to {owner.displayName}</h3>
              <SendForm
                clients={clients.map((c) => ({ id: c.clientId, name: c.clientName }))}
                templates={templates}
                send={sendAction.bind(null, owner.id)}
                preview={previewSendAction.bind(null, owner.id)}
              />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Commitments</CardTitle></CardHeader>
          <CardContent className="flex flex-col gap-6">
            {commitments.length === 0 && <p className="text-sm text-muted-foreground">No commitments recorded.</p>}
            {commitments.map((c) => <CommitmentCard key={c.id} ownerId={owner.id} c={c} />)}
            <div className="border-t pt-4">
              <h3 className="mb-2 font-medium">Record a commitment</h3>
              <CommitmentForm choices={choices} record={recordCommitmentAction.bind(null, owner.id)} preview={previewCommitmentAction.bind(null, owner.id)} />
            </div>
          </CardContent>
        </Card>

        {enrollments.length > 0 && (
          <Card>
            <CardHeader><CardTitle>Automations</CardTitle></CardHeader>
            <CardContent>
              <ul className="divide-y text-sm">
                {enrollments.map((e) => {
                  const reason = enrollmentReason(e);
                  return (
                    <li key={e.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                      <div className="flex flex-col gap-0.5">
                        <div>
                          <Link className="underline" href={`/automations/${e.automationId}`}>{e.automationName}</Link> at {e.clientName}{" "}
                          <Badge variant={e.status === "failed" ? "destructive" : "secondary"}>{e.status}</Badge>
                        </div>
                        <span className="text-muted-foreground">At: {describeStep(e.graph?.steps[e.currentStepId])}</span>
                        {reason && <span>{reason}</span>}
                      </div>
                      <EnrollmentActions
                        status={e.status}
                        retry={retryEnrollmentAction.bind(null, owner.id, e.id)}
                        skip={skipStepAction.bind(null, owner.id, e.id)}
                        cancel={cancelEnrollmentAction.bind(null, owner.id, e.id)}
                      />
                    </li>
                  );
                })}
              </ul>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader><CardTitle>Timeline</CardTitle></CardHeader>
          <CardContent>
            {timeline.length === 0 && <p className="text-sm text-muted-foreground">Nothing yet.</p>}
            <ul className="flex flex-col gap-1 text-sm">
              {timeline.map((e) => (
                <li key={e.id}><span className="text-muted-foreground">{formatDateTime(e.occurredAt)}</span> {e.text}</li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>
    </>
  );
}

const COMMITMENT_STATUS_TEXT: Record<CommitmentView["status"], string> = {
  active: "Active", completed: "Completed", broken: "Broken", cancelled: "Cancelled",
};

function CommitmentCard({ ownerId, c }: { ownerId: number; c: CommitmentView }) {
  return (
    <section className="flex flex-col gap-2 rounded-lg border p-3">
      <h3 className="flex flex-wrap items-center gap-2 font-medium">
        {c.clientName}: {formatCents(c.totalCents)} ({c.kind === "single" ? "one payment" : `${c.instalments.length} instalments`})
        <Badge variant={c.status === "broken" ? "destructive" : "secondary"}>{COMMITMENT_STATUS_TEXT[c.status]}</Badge>
      </h3>
      <p className="text-xs text-muted-foreground">
        Covers {c.receivables.map((r) => r.demandRef).join(", ")}. Recorded {formatDateTime(c.recordedAt)}.
        {c.status === "broken" && " An instalment was missed: what it covers can be chased again."}
        {c.status === "cancelled" && c.cancelReason ? ` Cancelled: ${c.cancelReason}.` : ""}
      </p>
      {c.overCommitted && (
        <p className="text-sm text-destructive">
          The promised total is more than what is now outstanding ({formatCents(c.currentOutstandingCents)}). Cancel and record it again if that is wrong.
        </p>
      )}
      {c.status === "completed" && c.receivables.some((r) => r.awaitingFileConfirmation) && (
        <p className="text-sm text-muted-foreground">Commitment completed, waiting for the accounts file to confirm payment.</p>
      )}
      <Table>
        <TableHeader><TableRow><TableHead>#</TableHead><TableHead>Date</TableHead><TableHead>Amount</TableHead><TableHead>Status</TableHead><TableHead /></TableRow></TableHeader>
        <TableBody>
          {c.instalments.map((i) => (
            <TableRow key={i.seq}>
              <TableCell>{i.seq}</TableCell>
              <TableCell>{formatDay(i.dueDate)}</TableCell>
              <TableCell>{formatCents(i.amountCents)}</TableCell>
              <TableCell>
                {i.status === "paid" ? `Paid${i.paidAt ? ` ${formatDateTime(i.paidAt)}` : ""}` : i.status === "missed" ? "Missed" : "Due"}
              </TableCell>
              <TableCell>
                {i.canMarkPaid && (
                  <OwnerActionForm action={markPaidAction.bind(null, ownerId, c.id, i.seq)}>
                    <Button type="submit" size="sm" variant="outline">Mark paid</Button>
                  </OwnerActionForm>
                )}
                {i.canUndo && (
                  <OwnerActionForm action={undoPaidAction.bind(null, ownerId, c.id, i.seq)} confirm="Undo this paid mark?">
                    <Button type="submit" size="sm" variant="ghost">Undo</Button>
                  </OwnerActionForm>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {c.status === "active" && (
        <OwnerActionForm action={cancelCommitmentAction.bind(null, ownerId, c.id)} className="flex flex-wrap items-center gap-2">
          <Input name="reason" placeholder="Reason for cancelling" aria-label="Cancel reason" className="w-60" />
          <Button type="submit" size="sm" variant="outline">Cancel commitment</Button>
        </OwnerActionForm>
      )}
    </section>
  );
}

type BubbleMessage = {
  id: number; direction: "outbound" | "inbound"; source: string; subject: string | null; body: string | null;
  status: "sending" | "sent" | "failed" | "cancelled" | null; failureReason: string | null; cancelReason: string | null;
  toAddress: string | null; sentAt: Date | null; receivedAt: Date | null; createdAt: Date; attempts: number;
};

function Bubble({ m, ownerId }: { m: BubbleMessage; ownerId: number }) {
  const inbound = m.direction === "inbound";
  const when = inbound ? m.receivedAt ?? m.createdAt : m.sentAt ?? m.createdAt;
  return (
    <div className={`max-w-2xl rounded-lg border p-3 text-sm ${inbound ? "ml-8 bg-muted" : ""}`}>
      <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>{SOURCE_TEXT[m.source] ?? m.source}</span>
        <span>{formatDateTime(when)}</span>
        {!inbound && m.toAddress && <span>to {m.toAddress}</span>}
        {m.status === "sending" && <Badge variant="secondary">Sending</Badge>}
        {m.status === "sent" && <Badge variant="secondary">Sent</Badge>}
        {m.status === "failed" && <Badge variant="destructive">Failed</Badge>}
        {m.status === "cancelled" && <Badge variant="secondary">Cancelled</Badge>}
      </div>
      {m.subject && <p className="font-medium">{m.subject}</p>}
      <pre className="whitespace-pre-wrap font-sans">{m.body ?? ""}</pre>
      {m.status === "failed" && (
        <OwnerActionForm action={retryMessageAction.bind(null, ownerId, m.id)} className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-destructive">Send failed: {FAILURE_TEXT[m.failureReason ?? ""] ?? m.failureReason} ({m.attempts} attempt{m.attempts === 1 ? "" : "s"})</span>
          <Button type="submit" size="sm" variant="outline">Retry</Button>
        </OwnerActionForm>
      )}
      {m.status === "cancelled" && m.cancelReason && <p className="mt-1 text-xs text-muted-foreground">Cancelled: {m.cancelReason}</p>}
    </div>
  );
}
