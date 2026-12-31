#!/usr/bin/env node
// Switches off what dev:up started, and nothing of other projects: its API and its database. The data stays, unless
// it is run with --wipe, which only deletes what this copy of the repo created.
import { stopApi } from "./lib/dev-process.mjs";
import { DEV, stopDatabase, writeStack } from "./lib/stack.mjs";
import { report, seconds } from "./lib/steps.mjs";
import { foreignVolumes } from "./lib/volumes.mjs";

const started = Date.now();
const wipe = process.argv.includes("--wipe");
if (wipe) {
  const foreign = foreignVolumes(DEV);
  if (foreign.length > 0) {
    console.log(
      `ERROR dev:down: ${foreign.join(", ")} was not created by this copy of the repo, so it is not deleted. Nothing was switched off; without --wipe the data stays.`,
    );
    process.exit(1);
  }
}
await stopApi();
writeStack(DEV);
const result = await stopDatabase("dev", DEV, { wipe });
if (!result.ok) {
  report(result);
  process.exit(1);
}
console.log(`down; local data ${wipe ? "wiped" : "kept"} (${seconds(Date.now() - started)})`);
