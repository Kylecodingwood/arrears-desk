#!/usr/bin/env node
// Project rules that types alone can't enforce. This replaces ESLint because
// typescript-eslint does not support TypeScript 7.0 (its peer range stops at
// 6.0); @babel/parser reads TS/TSX syntax without needing the `typescript`
// package.
//
//   npm run check:rules              check src/ and tests/
//   node scripts/check-rules.mjs f…  check specific files
//
// Every message must say what to write instead: future readers (often an AI)
// fix code from these messages. Never weaken a rule to make code pass; ask.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { parse } from "@babel/parser";

const ROOTS = ["src", "tests"];
const EXTENSIONS = [".ts", ".tsx", ".mts"];

// Files that own the thing a rule protects. src/lib/email.ts is the starter's
// email boundary and must not be modified, so rules a and f can't apply to it.
const EMAIL_BOUNDARY = "src/lib/email.ts";
const RAW_CLOCK_ALLOWED = new Set(["src/lib/clock.ts", EMAIL_BOUNDARY]);
const MESSAGING_SERVICE = "src/services/messaging.ts";
const WEBHOOKS_DIR = "src/app/api/webhooks/";
const WEBHOOK_EMAIL_IMPORTS = new Set(["getReceivedEmail", "EmailProviderError"]);
const MONEY_ALLOWED = new Set(["src/domain/money.ts", EMAIL_BOUNDARY]);

export const MESSAGES = {
  "no-raw-clock":
    "Use now() from @/lib/clock so time is controllable. In services: `const at = await now()`; in src/domain: take `now: Date` as a parameter. `new Date(value)` for parsing is fine.",
  "email-boundary":
    "All outbound email must go through services/messaging.ts, which checks eligibility first. Call the messaging service instead of @/lib/email (`import type` for its types is fine).",
  "email-boundary-webhook":
    "Webhooks may only import getReceivedEmail, EmailProviderError and types from @/lib/email. All outbound email must go through services/messaging.ts, which checks eligibility first.",
  "parameterised-sql":
    "Use parameterised queries ($1, $2). Write `.query(\"select ... where id = $1\", [id])`, never interpolate or concatenate values into the SQL text. A backtick string without ${} is fine for multi-line SQL.",
  "no-any":
    "Don't use `any`. Use `unknown` and narrow it (typeof / a type guard), or write the real type.",
  "no-ts-suppress":
    "Don't suppress type errors with @ts-ignore, @ts-expect-error or @ts-nocheck. Fix the types; if you can't, stop and ask.",
  "money-cents":
    "Money is integer cents: use the helpers in @/domain/money, never parseFloat / Number() / unary +. For a non-money integer use Number.parseInt(value, 10).",
  "layering":
    "src/app only calls src/services. Move the query into a function in src/db, call it from a service, and import the service here.",
  "default-now":
    "Business times come from the app clock: drop `default now()` and have the service pass `await now()` as a parameter. Only diagnostic columns named *_real_at (real time, for cross-checking provider logs) may use `default now()`.",
  "sql-in-db":
    "SQL lives in src/db. Move this .query() into a function in src/db/<area>.ts and call that function (from a service).",
  "single-main":
    "SidebarInset (src/components/ui/sidebar.tsx) already renders the page's <main>, so a page must not add another. Use <div> for the page's outer wrapper.",
};

const DOMAIN_MESSAGES = {
  pg: "src/domain is pure business logic: no database. Read data in src/db, then pass plain values into the domain function.",
  next: "src/domain is pure business logic: no Next.js. Keep framework code in src/app and pass plain values in.",
  fs: "src/domain is pure business logic: no file system. Read files in a service and pass the contents in.",
  email: "src/domain is pure business logic: no email. Return a decision (e.g. 'may send: yes/no, why') and let services/messaging.ts act on it.",
  db: "src/domain is pure business logic: no database. Read data in src/db, then pass plain values into the domain function.",
  services: "src/domain must not call services; services call the domain.",
  app: "src/domain must not import from src/app.",
  clock: "src/domain doesn't read the clock: take `now: Date` as a parameter; the service gets it with `await now()`.",
};

// --- module resolution -------------------------------------------------------

function stripExtension(spec) {
  return spec.replace(/\.(ts|tsx|mts|js|mjs)$/, "").replace(/\/index$/, "");
}

/** Turns an import specifier into a repo-relative module id ("src/lib/email") or a bare package name. */
export function resolveModule(file, spec) {
  if (spec.startsWith("@/")) return stripExtension(`src/${spec.slice(2)}`);
  if (spec.startsWith("./") || spec.startsWith("../")) {
    return stripExtension(path.posix.normalize(path.posix.join(path.posix.dirname(file), spec)));
  }
  return spec;
}

function isPackage(id, name) {
  return id === name || id.startsWith(`${name}/`);
}

function domainCategory(id) {
  if (isPackage(id, "pg")) return "pg";
  if (isPackage(id, "next")) return "next";
  if (["fs", "fs/promises", "node:fs", "node:fs/promises"].includes(id)) return "fs";
  if (id === "src/lib/email") return "email";
  if (id === "src/lib/db" || id === "src/db" || id.startsWith("src/db/")) return "db";
  if (id === "src/services" || id.startsWith("src/services/")) return "services";
  if (id === "src/app" || id.startsWith("src/app/")) return "app";
  if (id === "src/lib/clock") return "clock";
  return null;
}

// --- AST helpers -------------------------------------------------------------

const SKIP_KEYS = new Set(["loc", "start", "end", "extra", "leadingComments", "trailingComments", "innerComments", "comments", "tokens"]);

function walk(node, visit) {
  if (!node || typeof node.type !== "string") return;
  visit(node);
  for (const key of Object.keys(node)) {
    if (SKIP_KEYS.has(key)) continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) if (child && typeof child === "object") walk(child, visit);
    } else if (value && typeof value === "object") {
      walk(value, visit);
    }
  }
}

function isIdentifier(node, name) {
  return node?.type === "Identifier" && node.name === name;
}

function memberName(node) {
  if (node?.type !== "MemberExpression" && node?.type !== "OptionalMemberExpression") return null;
  if (node.computed) return node.property.type === "StringLiteral" ? node.property.value : null;
  return node.property.type === "Identifier" ? node.property.name : null;
}

function isMember(node, objectName, propertyName) {
  return memberName(node) === propertyName && isIdentifier(node.object, objectName);
}

function isCall(node) {
  return node.type === "CallExpression" || node.type === "OptionalCallExpression";
}

function isUnsafeSql(node) {
  if (!node) return false;
  if (node.type === "TemplateLiteral") return node.expressions.length > 0;
  if (node.type === "BinaryExpression" && node.operator === "+") return true;
  if (isCall(node) && memberName(node.callee) === "concat") return true;
  if (node.type === "ObjectExpression") {
    const text = node.properties.find(
      (p) => p.type === "ObjectProperty" && !p.computed && (isIdentifier(p.key, "text") || p.key.value === "text"),
    );
    return isUnsafeSql(text?.value);
  }
  return false;
}

// --- the check ---------------------------------------------------------------

/**
 * @param {string} file repo-relative path with forward slashes, e.g. "src/app/page.tsx"
 * @param {string} code
 */
export function checkSource(file, code) {
  const violations = [];
  const report = (node, rule, message = MESSAGES[rule]) => {
    const loc = node.loc?.start ?? { line: 1, column: 0 };
    violations.push({ file, line: loc.line, column: loc.column + 1, rule, message });
  };

  let ast;
  try {
    ast = parse(code, {
      sourceType: "module",
      plugins: file.endsWith(".tsx") ? ["typescript", "jsx"] : ["typescript"],
    });
  } catch (error) {
    report({ loc: { start: error.loc ?? { line: 1, column: 0 } } }, "parse-error", `Could not parse: ${error.message}`);
    return violations;
  }

  const inDomain = file.startsWith("src/domain/");
  const inApp = file.startsWith("src/app/");
  const inDb = file.startsWith("src/db/");

  /** @param {{ node: object, spec: string, typeOnly: boolean, names: string[] | null }} imp */
  const checkImport = ({ node, spec, typeOnly, names }) => {
    const id = resolveModule(file, spec);

    if (id === "src/lib/email" && !typeOnly && file !== MESSAGING_SERVICE && !inDomain) {
      if (file.startsWith(WEBHOOKS_DIR)) {
        if (names === null || names.some((n) => !WEBHOOK_EMAIL_IMPORTS.has(n))) {
          report(node, "email-boundary", MESSAGES["email-boundary-webhook"]);
        }
      } else {
        report(node, "email-boundary");
      }
    }

    if (inDomain) {
      const category = domainCategory(id);
      if (category) report(node, "domain-purity", DOMAIN_MESSAGES[category]);
    }

    if (inApp && (isPackage(id, "pg") || id === "src/lib/db" || id === "src/db" || id.startsWith("src/db/"))) {
      report(node, "layering");
    }
  };

  walk(ast.program, (node) => {
    // Imports and re-exports.
    if (node.type === "ImportDeclaration") {
      const typeOnly =
        node.importKind === "type" ||
        (node.specifiers.length > 0 && node.specifiers.every((s) => s.importKind === "type"));
      const names = node.specifiers.every((s) => s.type === "ImportSpecifier")
        ? node.specifiers.filter((s) => s.importKind !== "type").map((s) => s.imported.name ?? s.imported.value)
        : null;
      checkImport({ node, spec: node.source.value, typeOnly, names });
    } else if ((node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") && node.source) {
      checkImport({ node, spec: node.source.value, typeOnly: node.exportKind === "type", names: null });
    } else if (node.type === "ImportExpression" && node.source.type === "StringLiteral") {
      checkImport({ node, spec: node.source.value, typeOnly: false, names: null });
    } else if (
      isCall(node) &&
      (node.callee.type === "Import" || isIdentifier(node.callee, "require")) &&
      node.arguments[0]?.type === "StringLiteral"
    ) {
      checkImport({ node, spec: node.arguments[0].value, typeOnly: false, names: null });
    }

    // a. no-raw-clock
    if (!RAW_CLOCK_ALLOWED.has(file)) {
      if (node.type === "NewExpression" && isIdentifier(node.callee, "Date") && node.arguments.length === 0) {
        report(node, "no-raw-clock");
      } else if (isCall(node) && (isIdentifier(node.callee, "Date") || isMember(node.callee, "Date", "now"))) {
        report(node, "no-raw-clock");
      }
    }

    // d. parameterised-sql, h. sql-in-db
    if (isCall(node) && memberName(node.callee) === "query") {
      if (isUnsafeSql(node.arguments[0])) report(node.arguments[0], "parameterised-sql");
      if (file.startsWith("src/") && !inDb) report(node, "sql-in-db");
    }

    // j. single-main: the layout's SidebarInset is the only <main> landmark.
    if (inApp && node.type === "JSXOpeningElement" && node.name.type === "JSXIdentifier" && node.name.name === "main") {
      report(node, "single-main");
    }

    // e. no-any
    if (node.type === "TSAnyKeyword") report(node, "no-any");

    // f. money-cents
    if (!MONEY_ALLOWED.has(file)) {
      if (
        isCall(node) &&
        (isIdentifier(node.callee, "parseFloat") ||
          isIdentifier(node.callee, "Number") ||
          isMember(node.callee, "Number", "parseFloat") ||
          isMember(node.callee, "globalThis", "parseFloat"))
      ) {
        report(node, "money-cents");
      } else if (node.type === "UnaryExpression" && node.operator === "+" && node.argument.type !== "NumericLiteral") {
        report(node, "money-cents");
      }
    }
  });

  // e. no-ts-suppress
  for (const comment of ast.comments ?? []) {
    if (/@ts-(ignore|expect-error|nocheck)\b/.test(comment.value)) report(comment, "no-ts-suppress");
  }

  return violations;
}

// --- migrations (rule i) -----------------------------------------------------

const MIGRATIONS_DIR = "migrations";
// 001 was applied before this rule existed and must not be edited (its
// updated_at is a diagnostic stamp on the single-row clock table).
const MIGRATIONS_EXEMPT = new Set(["migrations/001_app_clock.sql"]);
const REAL_TIME_DEFAULT =
  /\bdefault\s*\(*\s*(?:now|clock_timestamp|statement_timestamp|transaction_timestamp)\s*\(\s*\)|\bdefault\s*\(*\s*(?:current_timestamp|localtimestamp)\b/gi;

/**
 * Rule i: in migrations, a real-time default (`default now()` etc.) is only allowed on `*_real_at` columns.
 * @param {string} file repo-relative path, e.g. "migrations/002_x.sql"
 * @param {string} sql
 */
export function checkMigration(file, sql) {
  const violations = [];
  if (MIGRATIONS_EXEMPT.has(file)) return violations;
  // Blank out comments, keeping offsets so line numbers stay right.
  const code = sql
    .replace(/--[^\n]*/g, (m) => " ".repeat(m.length))
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  for (const match of code.matchAll(REAL_TIME_DEFAULT)) {
    const before = code.slice(0, match.index);
    // The column definition starts after the last "," or "(" (or after add/alter column).
    const segment = before
      .slice(Math.max(before.lastIndexOf(","), before.lastIndexOf("(")) + 1)
      .replace(/^\s*(?:add\s+column(?:\s+if\s+not\s+exists)?|alter\s+column)\s+/i, "")
      .trim();
    const column = segment.split(/\s+/)[0].replace(/"/g, "").toLowerCase();
    if (column.endsWith("_real_at")) continue;
    const line = before.split("\n").length;
    const column1 = match.index - before.lastIndexOf("\n");
    violations.push({ file, line, column: column1, rule: "default-now", message: MESSAGES["default-now"] });
  }
  return violations;
}

// --- CLI ---------------------------------------------------------------------

function listFiles(root) {
  let entries;
  try {
    entries = readdirSync(root, { recursive: true, withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isFile() && EXTENSIONS.some((ext) => e.name.endsWith(ext)))
    .map((e) => path.posix.join(path.relative(process.cwd(), e.parentPath).split(path.sep).join("/"), e.name))
    .filter((f) => !f.split("/").includes("node_modules"));
}

function listMigrations() {
  try {
    return readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .map((f) => `${MIGRATIONS_DIR}/${f}`);
  } catch {
    return [];
  }
}

function main() {
  const args = process.argv.slice(2);
  const files = (args.length > 0 ? args.map((f) => f.split(path.sep).join("/")) : ROOTS.flatMap(listFiles)).sort();
  const sqlFiles = args.length > 0 ? args.filter((f) => f.endsWith(".sql")) : listMigrations();
  const violations = [
    ...files.filter((f) => !f.endsWith(".sql")).flatMap((file) => checkSource(file, readFileSync(file, "utf8"))),
    ...sqlFiles.flatMap((file) => checkMigration(file, readFileSync(file, "utf8"))),
  ];

  for (const v of violations) {
    console.log(`${v.file}:${v.line}:${v.column}  [${v.rule}]  ${v.message}`);
  }
  if (violations.length > 0) {
    console.log(
      `\ncheck-rules: ${violations.length} problem(s) in ${new Set(violations.map((v) => v.file)).size} file(s). ` +
        "Fix the code as each message says. Never weaken or disable a rule to make this pass; ask first.",
    );
    process.exit(1);
  }
  console.log(`check-rules: ${files.length + sqlFiles.length} files OK`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
