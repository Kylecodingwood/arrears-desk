import { describe, expect, it } from "vitest";

import { inReplyToIds, matchInbound, replyTokens, type InboundLookup } from "@/domain/inbound";

const TOKEN = "k3j9x0q7w2m5n8p1r4t6";
const OTHER = "z9y8x7w6v5u4t3s2r1q0";

function lookup(extra: Partial<InboundLookup> = {}): InboundLookup {
  return {
    byReplyToken: (t) => (t === TOKEN ? { messageId: 10, ownerId: 1 } : null),
    byRfcMessageId: (id) => (id === "abc@mail.example" ? { messageId: 20, ownerId: 2 } : null),
    ownerIdsByEmail: () => [],
    ...extra,
  };
}
const email = (extra: { from?: string; to?: string[]; headers?: Record<string, string> } = {}) => ({
  from: "dev@example.com", to: [`reply+${TOKEN}@in.example.com`], headers: {}, ...extra,
});

describe("matchInbound", () => {
  it("the reply token comes first, even when In-Reply-To and the sender point elsewhere", () => {
    const l = lookup({ ownerIdsByEmail: () => [3] });
    const result = matchInbound(email({ headers: { "In-Reply-To": "<abc@mail.example>" } }), l);
    expect(result).toEqual({ matched: true, via: "reply_token", ownerId: 1, inReplyToMessageId: 10 });
  });
  it("In-Reply-To is next when the token is unknown (any header case, angle brackets)", () => {
    const result = matchInbound(
      email({ to: [`${OTHER}@in.example.com`], headers: { "in-reply-to": "<abc@mail.example>" } }),
      lookup(),
    );
    expect(result).toEqual({ matched: true, via: "in_reply_to", ownerId: 2, inReplyToMessageId: 20 });
  });
  it("falls back to the sender when exactly one owner has that address", () => {
    const result = matchInbound(email({ to: ["info@in.example.com"], from: "Una <UNA@example.com>" }), lookup({
      ownerIdsByEmail: (a) => (a === "una@example.com" ? [5, 5] : []),
    }));
    expect(result).toEqual({ matched: true, via: "sender", ownerId: 5, inReplyToMessageId: null });
  });
  it("Úna Daly and Liam Gallagher share an inbox: never guess, go to Unmatched", () => {
    const result = matchInbound(email({ to: ["info@in.example.com"], from: "shared@example.com" }), lookup({
      ownerIdsByEmail: () => [5, 6],
    }));
    expect(result).toEqual({ matched: false, reason: "sender_shared_by_owners" });
  });
  it("an unknown sender with no token is Unmatched", () => {
    expect(matchInbound(email({ to: ["info@in.example.com"] }), lookup())).toEqual({
      matched: false, reason: "no_token_and_unknown_sender",
    });
  });
});

describe("helpers", () => {
  it("replyTokens reads tokens from the local part only", () => {
    expect(replyTokens([`Support <reply+${TOKEN}@in.example.com>`, "info@in.example.com", `${OTHER}@in.example.com`])).toEqual([TOKEN, OTHER]);
    expect(replyTokens([`x@${TOKEN}.example.com`])).toEqual([]);
  });
  it("inReplyToIds", () => {
    expect(inReplyToIds({ "In-Reply-To": "<a@b> <c@d>" })).toEqual(["a@b", "c@d"]);
    expect(inReplyToIds({})).toEqual([]);
  });
});
