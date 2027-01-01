#!/usr/bin/env node
// Brings the local environment up with one command: dependencies, git hooks, database with its migrations, .dev.vars
// and the API. Safe to repeat. Says on one line whether it is ready.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { completeDevVars } from "./lib/dev-vars.mjs";
import { stopApi, PID } from "./lib/dev-process.mjs";
import { API_PORT, addresses, DEV, ensureNetwork, freePort, migrate, startSupabase, writeStack } from "./lib/stack.mjs";
import { report, run, seconds } from "./lib/steps.mjs";
import { foreignVolumes, noteNewVolumes, volumesOf } from "./lib/volumes.mjs";

const started = Date.now();
const URL_API = `http://127.0.0.1:${API_PORT}`;
const LOG = "logs/dev/api.log";
const finish = (message) => {
  console.log(`${message} (${seconds(Date.now() - started)})`);
  process.exit(message.startsWith("READY") ? 0 : 1);
};
const must = async (step) => {
  if (!report(await step)) finish("ERROR dev:up: the environment is not ready");
};

mkdirSync("logs/dev", { recursive: true });
if (!existsSync("node_modules")) await must(run("dev", "dependencies", "npm", ["ci"]));
await must(run("dev", "hooks", "npm", ["run", "-s", "hooks:install"]));
let volumes;
try {
  writeStack(DEV);
  ensureNetwork(DEV);
  volumes = volumesOf(DEV);
} catch (error) {
  finish(
    `ERROR dev:up: Docker does not answer: ${
      String(error.stderr || error.message)
        .trim()
        .split("\n")[0]
    }`,
  );
}
const database = await startSupabase("dev", DEV);
noteNewVolumes(DEV, volumes);
await must(database);
if (foreignVolumes(DEV).length > 0)
  console.log(
    `note  the data of ${DEV.project} was created by another copy of the repo; BPMNSMART_STACK gives this one its own`,
  );
await must(migrate("dev", DEV));
const { databaseUrl, supabaseUrl, publishableKey } = addresses(DEV);
const added = completeDevVars(".dev.vars", databaseUrl);
// What the web needs to sign in locally. The key is made to be seen by browsers.
console.log(`ok    auth ${supabaseUrl} · publishable key ${publishableKey}`);
console.log(`ok    .dev.vars: ${added.length > 0 ? `added ${added.join(", ")}` : "complete"}`);

await stopApi();
const log = openSync(LOG, "w");
const child = spawn(
  "node_modules/.bin/wrangler",
  ["dev", "--ip", "127.0.0.1", "--port", String(API_PORT), "--inspector-port", String(await freePort())],
  {
    // Its own group, so that stopping it also stops the workerd it starts.
    detached: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, CI: "1", NO_COLOR: "1", WRANGLER_HIDE_BANNER: "true" },
  },
);
child.unref();
writeFileSync(PID, String(child.pid));

let exited = false;
child.on("exit", () => (exited = true));
let state = "no answer";
for (let attempt = 0; attempt < 60 && !exited; attempt += 1) {
  try {
    const response = await fetch(`${URL_API}/health`, { signal: AbortSignal.timeout(5000) });
    if (response.ok && !exited) finish(`READY ${URL_API} · database migrated on 127.0.0.1:4930`);
    state = `health ${response.status}`;
  } catch {
    state = "no answer";
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
}
finish(`ERROR dev:up: the API is not ready (${exited ? "it stopped" : state}) → ${LOG}`);
