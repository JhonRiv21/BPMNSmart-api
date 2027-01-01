#!/usr/bin/env node
// npm run stack:down -- --name <name>
// Removes that stack with its data, and nothing of any other. Only if this copy of the repo created it.
import { mkdirSync } from "node:fs";
import { parseArgs } from "node:util";
import { fail, namedStack, removeStack } from "./lib/named-stack.mjs";
import { report, seconds } from "./lib/steps.mjs";
import { foreignVolumes } from "./lib/volumes.mjs";

const started = Date.now();
const { values } = parseArgs({ options: { name: { type: "string" } } });
const stack = namedStack("stack:down", values.name);
let foreign;
try {
  foreign = foreignVolumes(stack);
} catch {
  fail("stack:down: Docker does not answer");
}
if (foreign.length > 0)
  fail(`stack:down: ${foreign.join(", ")} was not created by this copy of the repo, so nothing was touched`);
mkdirSync(stack.dir, { recursive: true });
const result = await removeStack(stack);
if (!result.ok) {
  report(result);
  process.exit(1);
}
console.log(`down; ${stack.project} and its data removed (${seconds(Date.now() - started)})`);
