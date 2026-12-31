#!/usr/bin/env node
// Switches off what dev:up started, and nothing of other projects: its API and its database. The data stays, unless
// it is run with --wipe.
import { stopApi } from "./lib/dev-process.mjs";
import { DEV, stopDatabase } from "./lib/stack.mjs";
import { report, seconds } from "./lib/steps.mjs";

const started = Date.now();
const wipe = process.argv.includes("--wipe");
await stopApi();
const result = await stopDatabase("dev", DEV, { wipe });
if (!result.ok) {
  report(result);
  process.exit(1);
}
console.log(`down; local data ${wipe ? "wiped" : "kept"} (${seconds(Date.now() - started)})`);
