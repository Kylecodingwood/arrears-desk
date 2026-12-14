// Shared setup for the sending scenarios: the original file imported, the local
// mailbox forced on (no failures of its own), and a fixed app clock.
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { setNow, resetClock } from "@/lib/clock";
import { check, resetDb, testPool } from "./db";
import { fileText, ORIGINAL, runImport } from "./import";

// Local mode, and no simulated provider failures: scenarios inject their own.
delete process.env.RESEND_API_KEY;
process.env.EMAIL_LOCAL_FAILURE_RATE = "0";

const decide = (item: { kind: string }) =>
  item.kind === "unit_owner_conflict" ? { ownerNameKey: "aoife byrne" }
    : item.kind === "contact_conflict" ? { value: "una.daly17@example.com" } : undefined;
const merges = { "aoife byrne": "merge", "declan kennedy": "distinct" } as const;

export async function importOriginal(): Promise<void> {
  await resetDb();
  const run = await runImport(fileText(ORIGINAL), { fileName: "original.csv", decide, merges });
  check(run.commit?.ok, `import commits: ${JSON.stringify(run.commit)}`);
}

export async function ownerId(name: string): Promise<number> {
  const { rows } = await testPool.query<{ id: string }>("select id::text from owner where display_name = $1", [name]);
  check(rows.length === 1, `one Owner called ${name}`);
  return Number.parseInt(rows[0].id, 10);
}

export async function harbourClientId(): Promise<number> {
  const { rows } = await testPool.query<{ id: string }>("select id::text from client where name like 'Harbour%'");
  check(rows.length === 1, "one Harbour client");
  return Number.parseInt(rows[0].id, 10);
}

export async function freezeClock(iso: string): Promise<Date> {
  const at = new Date(iso);
  await setNow(at, { speed: 0 });
  return at;
}

export { resetClock };

export const newGroup = (): string => randomUUID();

/** Files in .mailbox/outbox/ written for an idempotency key. */
export function outboxFiles(idempotencyKey: string): Array<{ replyTo: string | null; to: string; text: string }> {
  const dir = path.join(process.cwd(), ".mailbox", "outbox");
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  return names
    .map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as { idempotencyKey: string | null; replyTo: string | null; to: string; text: string })
    .filter((m) => m.idempotencyKey === idempotencyKey);
}

export async function one<T>(sql: string, params: unknown[]): Promise<T> {
  const { rows } = await testPool.query(sql, params);
  check(rows.length === 1, `expected one row for: ${sql}`);
  return rows[0] as T;
}
