// Resend posts here when someone replies to one of our emails. The signature is
// checked against the raw body first; only then is anything read or stored.
// Status codes: 401 bad signature (nothing stored), 204 an event we do not use,
// 200 handled (including a repeated delivery), 500 the reply could not be
// fetched right now (Resend will deliver again), 422 it can never be fetched.
import { Webhook } from "svix";

import { recordInbound } from "@/services/messaging";

type WebhookEvent = { type?: string; data?: { email_id?: string } };

export async function POST(request: Request) {
  // The signature covers the exact bytes sent, so read the text, not parsed JSON.
  const payload = await request.text();
  const svixId = request.headers.get("svix-id") ?? "";
  const headers = {
    "svix-id": svixId,
    "svix-timestamp": request.headers.get("svix-timestamp") ?? "",
    "svix-signature": request.headers.get("svix-signature") ?? "",
  };

  let event: WebhookEvent;
  try {
    const secret = process.env.RESEND_WEBHOOK_SECRET;
    if (!secret) throw new Error("no webhook secret");
    new Webhook(secret).verify(payload, headers);
    event = JSON.parse(payload) as WebhookEvent;
  } catch {
    return Response.json({ error: "Invalid signature" }, { status: 401 });
  }

  if (event.type !== "email.received") return new Response(null, { status: 204 });

  const result = await recordInbound({ event, svixId });
  if (result.ok) return Response.json({ ok: true, matched: result.value.matched });
  if (result.code === "fetch_failed") {
    const retryable = (result.detail as { retryable?: boolean } | undefined)?.retryable !== false;
    return Response.json({ error: result.message }, { status: retryable ? 500 : 422 });
  }
  if (result.code === "not_a_received_email") return Response.json({ error: result.message }, { status: 400 });
  return Response.json({ error: result.message }, { status: 500 });
}
