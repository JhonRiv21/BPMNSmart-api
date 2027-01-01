#!/usr/bin/env node
// npm run gate        → everything, with Docker. Under 10 minutes.
// npm run gate:quick  → what needs no container. Under 2 minutes.
// It repeats all that the pre-commit does, so skipping the hook gains nothing.
import { rmSync } from "node:fs";
import { CHECKS, REPORTS } from "./lib/checks.mjs";
import { runGate } from "./lib/gate.mjs";

const mode = process.argv[2] === "quick" ? "quick" : "full";
const QUICK = [
  "format",
  "eslint",
  "boundaries",
  "findings",
  "scenarios",
  "types-worker",
  "types-node",
  "types-probe",
  "openapi",
  "unit",
  "build",
];
const FULL = [...QUICK, "secrets", "git-hooks", "integration", "built-scenarios"];

// Results of an earlier run must never count for this one.
for (const file of Object.values(REPORTS)) rmSync(file, { force: true });

const steps = FULL.map((name) => ({
  name,
  ...CHECKS[name],
  // The two long ones that need Docker: each works on its own containers and folders.
  together: name === "git-hooks" || name === "integration",
  modes: QUICK.includes(name) ? ["quick", "full"] : ["full"],
}));
process.exit((await runGate(mode, steps)) ? 0 : 1);
