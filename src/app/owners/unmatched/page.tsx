import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { OwnerActionForm } from "@/components/owners/action-form";
import { formatDateTime } from "@/components/owners/format";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { listUnmatched } from "@/services/messaging";
import { listOwners } from "@/services/owners";
import { attachUnmatchedAction } from "./actions";

export const dynamic = "force-dynamic";

const REASON_TEXT: Record<string, string> = {
  no_token_and_unknown_sender: "No reply token, and the sender is not a known owner",
  sender_shared_by_owners: "The sender's address is shared by several owners",
};

export default async function Page() {
  const [unmatched, owners] = await Promise.all([listUnmatched(), listOwners({ sort: "name" })]);
  const list = unmatched.ok ? unmatched.value : [];
  const choices = owners.ok ? owners.value : [];
  return (
    <>
      <PageHeader title="Unmatched replies" description="Replies we could not match to one owner" />
      <div className="flex flex-1 flex-col gap-4 p-6">
        <Link className="text-sm underline" href="/owners">Back to owners</Link>
        {!unmatched.ok && <p className="text-sm text-destructive">{unmatched.message}</p>}
        {list.length === 0 && <p className="text-sm text-muted-foreground">Nothing waiting. Every reply has an owner.</p>}
        {list.map((u) => (
          <Card key={u.providerEmailId}>
            <CardHeader>
              <CardTitle>{u.subject ?? "(no subject)"}</CardTitle>
              <p className="text-sm text-muted-foreground">
                From {u.fromAddress}, {formatDateTime(u.receivedAt)}. {REASON_TEXT[u.reason] ?? u.reason}
              </p>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <pre className="whitespace-pre-wrap font-sans text-sm">{u.textBody ?? ""}</pre>
              <OwnerActionForm action={attachUnmatchedAction.bind(null, u.providerEmailId)} className="flex flex-wrap items-center gap-2">
                <select name="ownerId" required defaultValue="" className="h-8 max-w-sm rounded-lg border border-input bg-transparent px-2 text-sm">
                  <option value="" disabled>Choose the owner</option>
                  {choices.map((o) => <option key={o.ownerId} value={o.ownerId}>{o.name}{o.email ? ` <${o.email}>` : ""}</option>)}
                </select>
                <Button type="submit">Attach to owner</Button>
              </OwnerActionForm>
            </CardContent>
          </Card>
        ))}
      </div>
    </>
  );
}
