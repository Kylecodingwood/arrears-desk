#!/usr/bin/env node
// One command to check everything: npm run verify
// Runs every step even if an earlier one fails, prints a summary, and exits
// non-zero if any step failed.

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";

const SCENARIOS_DIR = path.join("scripts", "scenarios");

function scenarioFiles() {
  try {
    return readdirSync(SCENARIOS_DIR)
      .filter((f) => /\.(mjs|ts|mts)$/.test(f))
      .sort()
      .map((f) => path.join(SCENARIOS_DIR, f));
  } catch {
    return [];
  }
}

const steps = [
  { name: "typecheck", command: ["npm", "run", "-s", "typecheck"] },
  { name: "check:rules", command: ["npm", "run", "-s", "check:rules"] },
  { name: "test", command: ["npm", "run", "-s", "test"] },
  ...scenarioFiles().map((file) => ({
    name: `scenario ${path.basename(file)}`,
    command: ["npx", "tsx", file],
  })),
];

const results = [];
for (const step of steps) {
  console.log(`\n=== ${step.name}: ${step.command.join(" ")}`);
  const started = performance.now();
  const { status } = spawnSync(step.command[0], step.command.slice(1), { stdio: "inherit" });
  results.push({ name: step.name, ok: status === 0, seconds: (performance.now() - started) / 1000 });
}
if (scenarioFiles().length === 0) {
  results.push({ name: "scenarios", ok: null, seconds: 0 });
}

console.log("\n=== verify summary");
for (const r of results) {
  const label = r.ok === null ? "SKIP" : r.ok ? "PASS" : "FAIL";
  const note = r.ok === null ? "(none in scripts/scenarios yet)" : `${r.seconds.toFixed(1)}s`;
  console.log(`${label}  ${r.name.padEnd(28)} ${note}`);
}

const failed = results.filter((r) => r.ok === false);
if (failed.length > 0) {
  console.log(`\nverify: FAILED (${failed.map((r) => r.name).join(", ")})`);
  process.exit(1);
}
console.log("\nverify: OK");
