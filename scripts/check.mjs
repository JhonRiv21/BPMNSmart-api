#!/usr/bin/env node
// Runs one group of checks on its own: check.mjs lint | typecheck | test | build | format | hooks
import { CHECKS } from "./lib/checks.mjs";
import { report, run, seconds } from "./lib/steps.mjs";

const GROUPS = {
  lint: ["format", "eslint", "boundaries", "findings", "secrets"],
  typecheck: ["types-worker", "types-node", "types-probe"],
  test: ["unit"],
  build: ["build"],
  format: ["format-write"],
  hooks: ["hooks"],
};
const group = process.argv[2];
if (!GROUPS[group]) {
  console.log(`usage: check.mjs ${Object.keys(GROUPS).join("|")}`);
  process.exit(1);
}
const started = Date.now();
let ok = true;
for (const name of GROUPS[group]) {
  const { command, args, env } = CHECKS[name];
  ok = report(await run("checks", name, command, args, { env })) && ok;
}
console.log(`${ok ? "ok   " : "ERROR"} ${group} (${seconds(Date.now() - started)})`);
process.exit(ok ? 0 : 1);
