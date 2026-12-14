// Matching an incoming email to an Owner and the message it answers (pure).
// Every email is redirected to one mailbox, so the sender address says little:
// the reply token in the To address comes first, then In-Reply-To, and only
// then the sender, and only when exactly one Owner has that address.

export type InboundEmail = {
  from: string;
  to: string[];
  /** Header names in any case. */
  headers: Record<string, string>;
};

export type MessageRef = { messageId: number; ownerId: number };

/** What the service has read from the database for this email. */
export type InboundLookup = {
  /** An outbound message by its reply token. */
  byReplyToken: (token: string) => MessageRef | null;
  /** An outbound message by the provider's RFC Message-ID (without angle brackets). */
  byRfcMessageId: (id: string) => MessageRef | null;
  /** Ids of the Owners (not merged) whose email address is this one. */
  ownerIdsByEmail: (email: string) => number[];
};

export type UnmatchedReason = "no_token_and_unknown_sender" | "sender_shared_by_owners";

export type InboundMatch =
  | { matched: true; via: "reply_token" | "in_reply_to"; ownerId: number; inReplyToMessageId: number }
  | { matched: true; via: "sender"; ownerId: number; inReplyToMessageId: null }
  | { matched: false; reason: UnmatchedReason };

const TOKEN = /^(?:reply[+_.-])?([a-z0-9]{20,64})$/;

/** The bare lower-case address in `Name <a@b.c>` or `a@b.c`. */
export function bareAddress(value: string): string {
  const angle = /<([^<>]+)>/.exec(value);
  return (angle ? angle[1] : value).trim().toLowerCase();
}

/** Reply tokens found in the local part of the To addresses, in order. */
export function replyTokens(to: string[]): string[] {
  const tokens: string[] = [];
  for (const address of to) {
    const bare = bareAddress(address);
    const at = bare.lastIndexOf("@");
    if (at <= 0) continue;
    const match = TOKEN.exec(bare.slice(0, at));
    if (match) tokens.push(match[1]);
  }
  return tokens;
}

function header(headers: Record<string, string>, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) if (key.toLowerCase() === wanted) return value;
  return undefined;
}

/** Message ids named by In-Reply-To, without angle brackets. */
export function inReplyToIds(headers: Record<string, string>): string[] {
  const value = header(headers, "In-Reply-To");
  if (!value) return [];
  const bracketed = [...value.matchAll(/<([^<>\s]+)>/g)].map((m) => m[1]);
  return bracketed.length > 0 ? bracketed : value.trim() ? [value.trim()] : [];
}

export function matchInbound(email: InboundEmail, lookup: InboundLookup): InboundMatch {
  for (const token of replyTokens(email.to)) {
    const ref = lookup.byReplyToken(token);
    if (ref) return { matched: true, via: "reply_token", ownerId: ref.ownerId, inReplyToMessageId: ref.messageId };
  }
  for (const id of inReplyToIds(email.headers)) {
    const ref = lookup.byRfcMessageId(id);
    if (ref) return { matched: true, via: "in_reply_to", ownerId: ref.ownerId, inReplyToMessageId: ref.messageId };
  }
  const owners = [...new Set(lookup.ownerIdsByEmail(bareAddress(email.from)))];
  if (owners.length === 1) return { matched: true, via: "sender", ownerId: owners[0], inReplyToMessageId: null };
  return { matched: false, reason: owners.length > 1 ? "sender_shared_by_owners" : "no_token_and_unknown_sender" };
}
