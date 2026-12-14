// SQL for outgoing email: messages, send attempts, the daily automation slot,
// and the conversation read. State updates carry the old status in the WHERE
// clause; no function here changes what was sent (subject, body, address, key).
import { expectOneRow, type Tx } from "@/db/tx";
import { pool } from "@/lib/db";

const int = (text: string): number => Number.parseInt(text, 10);

export type MessageSource = "manual" | "template" | "automation" | "commitment_confirmation";
export type MessageStatus = "sending" | "sent" | "failed" | "cancelled";

export type OutboundMessage = {
  id: number;
  ownerId: number;
  clientId: number;
  source: MessageSource;
  enrollmentId: number | null;
  subject: string;
  bodyText: string;
  toAddress: string;
  replyToken: string;
  idempotencyKey: string;
  status: MessageStatus;
  failureReason: string | null;
  attemptCount: number;
  firstAttemptRealAt: Date | null;
  nextRetryAt: Date | null;
};

type MessageDbRow = {
  id: string; owner_id: string; client_id: string; source: MessageSource; enrollment_id: string | null; subject: string;
  body_text: string; to_address: string; reply_token: string; idempotency_key: string; status: MessageStatus;
  failure_reason: string | null; attempt_count: number; first_attempt_real_at: Date | null; next_retry_at: Date | null;
};

const toMessage = (r: MessageDbRow): OutboundMessage => ({
  id: int(r.id), ownerId: int(r.owner_id), clientId: int(r.client_id), source: r.source,
  enrollmentId: r.enrollment_id === null ? null : int(r.enrollment_id), subject: r.subject, bodyText: r.body_text,
  toAddress: r.to_address, replyToken: r.reply_token, idempotencyKey: r.idempotency_key, status: r.status,
  failureReason: r.failure_reason, attemptCount: r.attempt_count, firstAttemptRealAt: r.first_attempt_real_at,
  nextRetryAt: r.next_retry_at,
});

export type NewOutbound = {
  ownerId: number;
  clientId: number;
  source: MessageSource;
  templateKey: string | null;
  sendGroupId: string | null;
  subject: string;
  bodyText: string;
  toAddress: string;
  replyToken: string;
  idempotencyKey: string;
  /** Set for an automated email: which enrollment and step it belongs to. */
  automation?: { automationId: number; enrollmentId: number; stepId: string };
  /** Set for a commitment confirmation: the commitment it confirms. */
  commitmentId?: number;
  /** App time; also the first retry time, so a crash before the send is picked up. */
  at: Date;
};

/**
 * Inserts a message in status `sending`. Returns null when a live message
 * already uses this idempotency key (a double click), without raising.
 */
export async function insertOutbound(tx: Tx, m: NewOutbound): Promise<number | null> {
  const { rows } = await tx.query<{ id: string }>(
    `insert into message
       (owner_id, client_id, direction, source, template_key, send_group_id, subject, body_text, to_address,
        reply_token, idempotency_key, status, next_retry_at, created_at, automation_id, enrollment_id, step_id, commitment_id)
     values ($1, $2, 'outbound', $3, $4, $5, $6, $7, $8, $9, $10, 'sending', $11, $11, $12, $13, $14, $15)
     on conflict (idempotency_key) where status <> 'cancelled' do nothing
     returning id::text`,
    [m.ownerId, m.clientId, m.source, m.templateKey, m.sendGroupId, m.subject, m.bodyText, m.toAddress, m.replyToken,
      m.idempotencyKey, m.at, m.automation?.automationId ?? null, m.automation?.enrollmentId ?? null, m.automation?.stepId ?? null,
      m.commitmentId ?? null],
  );
  return rows[0] ? int(rows[0].id) : null;
}

export async function findLiveByIdempotencyKey(key: string): Promise<{ id: number; status: MessageStatus } | null> {
  const { rows } = await pool.query<{ id: string; status: MessageStatus }>(
    "select id::text, status from message where idempotency_key = $1 and status <> 'cancelled'",
    [key],
  );
  return rows[0] ? { id: int(rows[0].id), status: rows[0].status } : null;
}

export async function getOutbound(messageId: number): Promise<OutboundMessage | null> {
  const { rows } = await pool.query<MessageDbRow>(
    `select id::text, owner_id::text, client_id::text, source, enrollment_id::text, subject, body_text, to_address,
          reply_token, idempotency_key, status, failure_reason, attempt_count, first_attempt_real_at, next_retry_at
       from message where id = $1 and direction = 'outbound'`,
    [messageId],
  );
  return rows[0] ? toMessage(rows[0]) : null;
}

export async function lockOutbound(tx: Tx, messageId: number): Promise<OutboundMessage | null> {
  const { rows } = await tx.query<MessageDbRow>(
    `select id::text, owner_id::text, client_id::text, source, enrollment_id::text, subject, body_text, to_address,
          reply_token, idempotency_key, status, failure_reason, attempt_count, first_attempt_real_at, next_retry_at
       from message where id = $1 and direction = 'outbound' for update`,
    [messageId],
  );
  return rows[0] ? toMessage(rows[0]) : null;
}

export type MessageChange = {
  failureReason?: string;
  cancelReason?: string;
  sentAt?: Date;
  providerMessageId?: string;
  /** Only for a message that stays `sending`. */
  nextRetryAt?: Date;
  attemptCount?: number;
  firstAttemptAt?: Date;
  firstAttemptRealAt?: Date;
};

/**
 * `from` -> `to`. Each transition sets the fields that belong to it and clears
 * the rest (a failed message that is retried loses its failure reason). A lost
 * race throws ConflictError.
 */
export async function setMessageStatus(
  tx: Tx,
  id: number,
  from: MessageStatus,
  to: MessageStatus,
  fields: MessageChange = {},
): Promise<void> {
  const result = await tx.query(
    `update message
        set status = $3, failure_reason = $4, cancel_reason = $5, sent_at = $6, provider_message_id = $7,
            next_retry_at = $8, attempt_count = coalesce($9, attempt_count),
            first_attempt_at = coalesce(first_attempt_at, $10), first_attempt_real_at = coalesce(first_attempt_real_at, $11)
      where id = $1 and status = $2`,
    [id, from, to, fields.failureReason ?? null, fields.cancelReason ?? null, fields.sentAt ?? null,
      fields.providerMessageId ?? null, fields.nextRetryAt ?? null, fields.attemptCount ?? null,
      fields.firstAttemptAt ?? null, fields.firstAttemptRealAt ?? null],
  );
  expectOneRow(result.rowCount, `message ${id} ${from} -> ${to}`);
}

/** Changes that keep the message `sending` (a retry was scheduled). */
export async function scheduleRetry(
  tx: Tx,
  id: number,
  fields: { nextRetryAt: Date; attemptCount: number; firstAttemptAt: Date; firstAttemptRealAt: Date },
): Promise<void> {
  const result = await tx.query(
    `update message set next_retry_at = $2, attempt_count = $3, first_attempt_at = coalesce(first_attempt_at, $4),
            first_attempt_real_at = coalesce(first_attempt_real_at, $5)
      where id = $1 and status = 'sending'`,
    [id, fields.nextRetryAt, fields.attemptCount, fields.firstAttemptAt, fields.firstAttemptRealAt],
  );
  expectOneRow(result.rowCount, `message ${id} retry scheduling`);
}

export async function recordAttempt(
  tx: Tx,
  a: {
    messageId: number;
    attemptNo: number;
    idempotencyKey: string;
    at: Date;
    outcome: "success" | "retryable_error" | "permanent_error";
    errorMessage: string | null;
    providerMessageId: string | null;
  },
): Promise<void> {
  await tx.query(
    `insert into send_attempt (message_id, attempt_no, idempotency_key, attempted_at, outcome, error_message, provider_message_id)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [a.messageId, a.attemptNo, a.idempotencyKey, a.at, a.outcome, a.errorMessage, a.providerMessageId],
  );
}

export async function countAttempts(messageId: number): Promise<number> {
  const { rows } = await pool.query<{ n: string }>("select count(*)::text as n from send_attempt where message_id = $1", [messageId]);
  return int(rows[0].n);
}

/** Ids of `sending` messages due for a retry at `t`, oldest first. Locked only for this short transaction. */
export async function claimRetries(tx: Tx, t: Date, limit: number): Promise<number[]> {
  const { rows } = await tx.query<{ id: string }>(
    `select id::text from message
      where status = 'sending' and next_retry_at <= $1
      order by next_retry_at, id limit $2 for update skip locked`,
    [t, limit],
  );
  return rows.map((r) => int(r.id));
}

// ---------------------------------------------------------------- daily slot (automation only)

/** Takes the Owner's slot for an Irish day. False when the day already has one. */
export async function claimQuota(tx: Tx, q: { ownerId: number; irishDate: string; messageId: number; at: Date }): Promise<boolean> {
  const { rowCount } = await tx.query(
    `insert into automation_daily_quota (owner_id, irish_date, message_id, claimed_at)
     values ($1, $2, $3, $4) on conflict (owner_id, irish_date) do nothing`,
    [q.ownerId, q.irishDate, q.messageId, q.at],
  );
  return rowCount === 1;
}

export async function releaseQuota(tx: Tx, messageId: number): Promise<void> {
  await tx.query("delete from automation_daily_quota where message_id = $1", [messageId]);
}

/** The Irish day of the slot this message holds, as YYYY-MM-DD. */
export async function quotaDateOf(messageId: number): Promise<string | null> {
  const { rows } = await pool.query<{ d: string }>(
    "select to_char(irish_date, 'YYYY-MM-DD') as d from automation_daily_quota where message_id = $1",
    [messageId],
  );
  return rows[0]?.d ?? null;
}

// ---------------------------------------------------------------- enrollments touched by a send

/** The automation's enrollment stops with a failure; only a running one changes. */
export async function failEnrollment(tx: Tx, enrollmentId: number, reason: string, at: Date): Promise<boolean> {
  const { rowCount } = await tx.query(
    `update automation_enrollment set status = 'failed', failure_reason = $2, failed_at = $3, next_run_at = null, defer_code = null
      where id = $1 and status = 'running'`,
    [enrollmentId, reason, at],
  );
  return rowCount === 1;
}

export async function holdEnrollment(tx: Tx, enrollmentId: number, code: string, detail: string, at: Date): Promise<boolean> {
  const { rowCount } = await tx.query(
    `update automation_enrollment set status = 'held', hold_code = $2, hold_detail = $3, held_since = $4, defer_code = null
      where id = $1 and status = 'running'`,
    [enrollmentId, code, detail, at],
  );
  return rowCount === 1;
}

// ---------------------------------------------------------------- conversation

export type ConversationRow = {
  id: number;
  direction: "outbound" | "inbound";
  source: string;
  clientId: number | null;
  subject: string | null;
  body: string | null;
  toAddress: string | null;
  status: MessageStatus | null;
  failureReason: string | null;
  cancelReason: string | null;
  attemptCount: number;
  sentAt: Date | null;
  receivedAt: Date | null;
  createdAt: Date;
  inReplyToMessageId: number | null;
  sendGroupId: string | null;
};

/** Every message of one Owner, oldest first. Inbound bodies come from the stored email. */
export async function listConversation(ownerId: number): Promise<ConversationRow[]> {
  const { rows } = await pool.query<{
    id: string; direction: "outbound" | "inbound"; source: string; client_id: string | null; subject: string | null;
    body: string | null; to_address: string | null; status: MessageStatus | null; failure_reason: string | null;
    cancel_reason: string | null; attempt_count: number; sent_at: Date | null; received_at: Date | null; created_at: Date;
    in_reply_to_message_id: string | null; send_group_id: string | null;
  }>(
    `select m.id::text, m.direction, m.source, m.client_id::text,
            coalesce(m.subject, i.subject) as subject, coalesce(m.body_text, i.text_body) as body,
            m.to_address, m.status, m.failure_reason, m.cancel_reason, m.attempt_count, m.sent_at, m.received_at,
            m.created_at, m.in_reply_to_message_id::text, m.send_group_id::text
       from message m left join inbound_email i on i.provider_email_id = m.inbound_email_id
      where m.owner_id = $1
      order by coalesce(m.received_at, m.created_at), m.id`,
    [ownerId],
  );
  return rows.map((r) => ({
    id: int(r.id), direction: r.direction, source: r.source, clientId: r.client_id === null ? null : int(r.client_id),
    subject: r.subject, body: r.body, toAddress: r.to_address, status: r.status, failureReason: r.failure_reason,
    cancelReason: r.cancel_reason, attemptCount: r.attempt_count, sentAt: r.sent_at, receivedAt: r.received_at,
    createdAt: r.created_at, inReplyToMessageId: r.in_reply_to_message_id === null ? null : int(r.in_reply_to_message_id),
    sendGroupId: r.send_group_id,
  }));
}

export async function listClientNames(clientIds: number[]): Promise<Map<number, string>> {
  if (clientIds.length === 0) return new Map();
  const { rows } = await pool.query<{ id: string; name: string }>(
    "select id::text, name from client where id = any($1::bigint[])",
    [clientIds],
  );
  return new Map(rows.map((r) => [int(r.id), r.name]));
}

// ---------------------------------------------------------------- unmatched replies

export type UnmatchedEmail = {
  providerEmailId: string;
  fromAddress: string;
  subject: string | null;
  textBody: string | null;
  receivedAt: Date;
  reason: string;
};

/** Received emails the automatic match could not place and nobody has attached yet, newest first. */
export async function listUnmatchedEmails(): Promise<UnmatchedEmail[]> {
  const { rows } = await pool.query<{
    provider_email_id: string; from_address: string; subject: string | null; text_body: string | null;
    received_at: Date; unmatched_reason: string;
  }>(
    `select i.provider_email_id, i.from_address, i.subject, i.text_body, i.received_at, i.unmatched_reason
       from inbound_email i
      where i.match_result = 'unmatched'
        and not exists (select 1 from message m where m.inbound_email_id = i.provider_email_id)
      order by i.received_at desc, i.provider_email_id`,
  );
  return rows.map((r) => ({
    providerEmailId: r.provider_email_id, fromAddress: r.from_address, subject: r.subject, textBody: r.text_body,
    receivedAt: r.received_at, reason: r.unmatched_reason,
  }));
}

export async function findInboundEmailReceivedAt(tx: Tx, providerEmailId: string): Promise<Date | null> {
  const { rows } = await tx.query<{ received_at: Date }>(
    "select received_at from inbound_email where provider_email_id = $1",
    [providerEmailId],
  );
  return rows[0]?.received_at ?? null;
}

/** Puts a received email into an Owner's conversation. Null when the email already belongs to a message. */
export async function insertInboundMessage(
  tx: Tx,
  m: {
    ownerId: number;
    providerEmailId: string;
    source: "reply" | "unmatched_attach";
    receivedAt: Date;
    inReplyToMessageId: number | null;
    at: Date;
  },
): Promise<number | null> {
  const { rows } = await tx.query<{ id: string }>(
    `insert into message (owner_id, direction, source, inbound_email_id, received_at, in_reply_to_message_id, created_at)
     values ($1, 'inbound', $2, $3, $4, $5, $6)
     on conflict (inbound_email_id) do nothing
     returning id::text`,
    [m.ownerId, m.source, m.providerEmailId, m.receivedAt, m.inReplyToMessageId, m.at],
  );
  return rows[0] ? int(rows[0].id) : null;
}

export type NewInboundEmail = {
  providerEmailId: string;
  svixId: string;
  fromAddress: string;
  toAddresses: string[];
  subject: string | null;
  textBody: string | null;
  htmlBody: string | null;
  headers: Record<string, string>;
  rfcMessageId: string | null;
  receivedAt: Date;
  providerReceivedAt: Date | null;
  matchResult: "matched" | "unmatched";
  unmatchedReason: string | null;
};

/** Stores a received email once. A second delivery of the same email changes nothing. */
export async function insertInboundEmail(tx: Tx, e: NewInboundEmail): Promise<boolean> {
  const { rowCount } = await tx.query(
    `insert into inbound_email
       (provider_email_id, svix_id, from_address, to_addresses, subject, text_body, html_body, headers, rfc_message_id,
        received_at, provider_received_at, match_result, unmatched_reason)
     values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13)
     on conflict (provider_email_id) do nothing`,
    [e.providerEmailId, e.svixId, e.fromAddress, JSON.stringify(e.toAddresses), e.subject, e.textBody, e.htmlBody,
      JSON.stringify(e.headers), e.rfcMessageId, e.receivedAt, e.providerReceivedAt, e.matchResult, e.unmatchedReason],
  );
  return rowCount === 1;
}

export type StoredInbound = { matchResult: "matched" | "unmatched"; receivedAt: Date };

/** The stored row for an email: what the first delivery decided stays decided. */
export async function getStoredInbound(tx: Tx, providerEmailId: string): Promise<StoredInbound | null> {
  const { rows } = await tx.query<{ match_result: "matched" | "unmatched"; received_at: Date }>(
    "select match_result, received_at from inbound_email where provider_email_id = $1",
    [providerEmailId],
  );
  return rows[0] ? { matchResult: rows[0].match_result, receivedAt: rows[0].received_at } : null;
}

/** Outbound messages by reply token: token -> message and its Owner. */
export async function findOutboundByReplyTokens(tx: Tx, tokens: string[]): Promise<Map<string, { messageId: number; ownerId: number }>> {
  if (tokens.length === 0) return new Map();
  const { rows } = await tx.query<{ id: string; owner_id: string; reply_token: string }>(
    "select id::text, owner_id::text, reply_token from message where direction = 'outbound' and reply_token = any($1::text[])",
    [tokens],
  );
  return new Map(rows.map((r) => [r.reply_token, { messageId: int(r.id), ownerId: int(r.owner_id) }]));
}

/** Outbound messages by the provider's id: provider id -> message and its Owner. */
export async function findOutboundByProviderIds(tx: Tx, ids: string[]): Promise<Map<string, { messageId: number; ownerId: number }>> {
  if (ids.length === 0) return new Map();
  const { rows } = await tx.query<{ id: string; owner_id: string; provider_message_id: string }>(
    "select id::text, owner_id::text, provider_message_id from message where direction = 'outbound' and provider_message_id = any($1::text[])",
    [ids],
  );
  return new Map(rows.map((r) => [r.provider_message_id, { messageId: int(r.id), ownerId: int(r.owner_id) }]));
}

/** Ids of the Owners (not merged) whose email address is this one. */
export async function findOwnerIdsByEmail(tx: Tx, email: string): Promise<number[]> {
  const { rows } = await tx.query<{ id: string }>(
    "select id::text from owner where lower(email) = $1 and merged_into_owner_id is null order by id",
    [email],
  );
  return rows.map((r) => int(r.id));
}

/** Automated email to this Owner stops until staff resume it (rule 10). Keeps the first reply if already set. */
export async function markOwnerStoppedByReply(tx: Tx, ownerId: number, messageId: number, at: Date): Promise<void> {
  await tx.query(
    `update owner set stopped_by_reply_at = $3, stopped_by_reply_message_id = $2, updated_at = $3
      where id = $1 and stopped_by_reply_at is null`,
    [ownerId, messageId, at],
  );
}
