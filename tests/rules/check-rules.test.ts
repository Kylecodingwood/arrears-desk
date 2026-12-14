import { describe, expect, it } from "vitest";

import { checkMigration, checkSource } from "../../scripts/check-rules.mjs";

function rules(file: string, code: string): string[] {
  return checkSource(file, code).map((v) => v.rule);
}

describe("check-rules", () => {
  describe("a. no-raw-clock", () => {
    it("flags new Date(), Date() and Date.now() outside the clock", () => {
      expect(rules("src/services/x.ts", "const a = new Date();")).toEqual(["no-raw-clock"]);
      expect(rules("src/services/x.ts", "const a = Date.now();")).toEqual(["no-raw-clock"]);
      expect(rules("src/services/x.ts", "const a = Date();")).toEqual(["no-raw-clock"]);
    });
    it("allows parsing and the clock module itself", () => {
      expect(rules("src/services/x.ts", 'const a = new Date("2026-01-01");')).toEqual([]);
      expect(rules("src/lib/clock.ts", "const a = Date.now();")).toEqual([]);
    });
  });

  describe("b. email-boundary", () => {
    it("flags importing sendEmail outside services/messaging.ts", () => {
      expect(rules("src/services/owners.ts", 'import { sendEmail } from "@/lib/email";')).toEqual([
        "email-boundary",
      ]);
      expect(rules("src/app/x/page.tsx", 'import { sendEmail } from "../../lib/email";')).toEqual([
        "email-boundary",
      ]);
      expect(rules("src/services/x.ts", 'export { sendEmail } from "@/lib/email";')).toEqual([
        "email-boundary",
      ]);
      expect(rules("src/services/x.ts", 'const m = await import("@/lib/email");')).toEqual([
        "email-boundary",
      ]);
    });
    it("lets webhooks read replies but not send", () => {
      expect(
        rules("src/app/api/webhooks/resend/route.ts", 'import { getReceivedEmail } from "@/lib/email";'),
      ).toEqual([]);
      expect(
        rules("src/app/api/webhooks/resend/route.ts", 'import { sendEmail } from "@/lib/email";'),
      ).toEqual(["email-boundary"]);
    });
    it("allows messaging.ts and type-only imports", () => {
      expect(rules("src/services/messaging.ts", 'import { sendEmail } from "@/lib/email";')).toEqual([]);
      expect(rules("src/db/messages.ts", 'import type { SendEmailResult } from "@/lib/email";')).toEqual([]);
    });
  });

  describe("c. domain-purity", () => {
    it.each(["pg", "next/server", "@/lib/email", "@/lib/db", "node:fs", "fs/promises", "@/db/owners", "@/lib/clock"])(
      "flags %s in src/domain",
      (spec) => {
        expect(rules("src/domain/rules.ts", `import x from "${spec}";`)).toContain("domain-purity");
      },
    );
    it("allows pure helpers", () => {
      expect(rules("src/domain/rules.ts", 'import { irishHour } from "@/lib/irish-time";')).toEqual([]);
    });
  });

  describe("d. parameterised-sql", () => {
    it("flags interpolation and concatenation", () => {
      expect(rules("src/db/x.ts", "pool.query(`select * from t where id = ${id}`);")).toEqual([
        "parameterised-sql",
      ]);
      expect(rules("src/db/x.ts", 'pool.query("select * from t where id = " + id);')).toEqual([
        "parameterised-sql",
      ]);
      expect(rules("src/db/x.ts", "pool.query({ text: `select ${col} from t` });")).toEqual([
        "parameterised-sql",
      ]);
    });
    it("allows parameters and plain multi-line backticks", () => {
      expect(rules("src/db/x.ts", 'pool.query("select * from t where id = $1", [id]);')).toEqual([]);
      expect(rules("src/db/x.ts", "pool.query(`select *\n from t where id = $1`, [id]);")).toEqual([]);
    });
  });

  describe("e. no-any / no-ts-suppress", () => {
    it("flags any and suppression comments", () => {
      expect(rules("src/services/x.ts", "let a: any;")).toEqual(["no-any"]);
      expect(rules("src/services/x.ts", "const a = b as any;")).toEqual(["no-any"]);
      expect(rules("src/services/x.ts", "// @ts-ignore\nlet a = 1;")).toEqual(["no-ts-suppress"]);
      expect(rules("src/services/x.ts", "// @ts-expect-error\nlet a = 1;")).toEqual(["no-ts-suppress"]);
    });
    it("allows unknown", () => {
      expect(rules("src/services/x.ts", "let a: unknown;")).toEqual([]);
    });
  });

  describe("f. money-cents", () => {
    it("flags parseFloat, Number() and unary +", () => {
      expect(rules("src/services/x.ts", 'const a = parseFloat("1.5");')).toEqual(["money-cents"]);
      expect(rules("src/services/x.ts", "const a = Number(s);")).toEqual(["money-cents"]);
      expect(rules("src/services/x.ts", "const a = +s;")).toEqual(["money-cents"]);
    });
    it("allows parseInt, Number.* helpers and the money module", () => {
      expect(rules("src/services/x.ts", "const a = Number.parseInt(s, 10) + Number.MAX_SAFE_INTEGER;")).toEqual([]);
      expect(rules("src/domain/money.ts", "const a = Number(s);")).toEqual([]);
    });
  });

  describe("g. layering", () => {
    it("flags database imports in src/app", () => {
      expect(rules("src/app/owners/page.tsx", 'import { pool } from "@/lib/db";')).toEqual(["layering"]);
      expect(rules("src/app/owners/page.tsx", 'import { listOwners } from "@/db/owners";')).toEqual(["layering"]);
      expect(rules("src/app/owners/page.tsx", 'import { Pool } from "pg";')).toEqual(["layering"]);
    });
    it("allows services", () => {
      expect(rules("src/app/owners/page.tsx", 'import { listOwners } from "@/services/owners";')).toEqual([]);
    });
  });

  describe("h. sql-in-db", () => {
    it("flags .query() outside src/db", () => {
      expect(rules("src/services/x.ts", 'client.query("select 1");')).toEqual(["sql-in-db"]);
    });
    it("allows .query() in src/db", () => {
      expect(rules("src/db/x.ts", 'client.query("select 1");')).toEqual([]);
    });
  });

  describe("i. default-now (migrations)", () => {
    const migration = (sql: string) => checkMigration("migrations/010_x.sql", sql).map((v) => v.rule);
    it("allows default now() on *_real_at columns", () => {
      expect(
        migration("create table t (\n  id bigint,\n  recorded_real_at timestamptz not null default now()\n);"),
      ).toEqual([]);
    });
    it("flags default now() on business columns", () => {
      expect(migration("create table t (\n  created_at timestamptz not null default now()\n);")).toEqual([
        "default-now",
      ]);
      expect(migration("alter table t add column sent_at timestamptz default now();")).toEqual(["default-now"]);
    });
    it("flags a business column even when a *_real_at column is on the same line", () => {
      expect(migration("create table t (a_real_at timestamptz default now(), b_at timestamptz default now());")).toEqual([
        "default-now",
      ]);
    });
    it("ignores comments", () => {
      expect(migration("-- never default now() here\ncreate table t (id bigint);")).toEqual([]);
    });
  });

  it("messages tell the reader what to write instead", () => {
    const [violation] = checkSource("src/services/x.ts", "const a = new Date();");
    expect(violation.message).toContain("Use now() from @/lib/clock so time is controllable.");
    expect(violation).toMatchObject({ line: 1, column: 11 });
  });

  describe("j. single-main", () => {
    it("flags <main> in src/app pages", () => {
      expect(rules("src/app/owners/page.tsx", 'export default function P() { return <main className="p-6">x</main>; }')).toEqual([
        "single-main",
      ]);
    });
    it("allows a <div> wrapper and SidebarInset's own <main>", () => {
      expect(rules("src/app/owners/page.tsx", 'export default function P() { return <div className="p-6">x</div>; }')).toEqual([]);
      expect(rules("src/components/ui/sidebar.tsx", "export function SidebarInset() { return <main />; }")).toEqual([]);
    });
  });
});
