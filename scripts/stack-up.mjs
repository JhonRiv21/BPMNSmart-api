#!/usr/bin/env node
// npm run -s stack:up -- --name <name> --web-origin <origin>
// The real API over a Supabase of its own, born empty, for the tests of another repo. The standard output is one line of
// JSON when it is ready, and nothing when it is not; what goes wrong is told in the error output.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { startApi } from "./lib/dev-process.mjs";
import { completeDevVars } from "./lib/dev-vars.mjs";
import { configOf, fail, namedStack, removeStack } from "./lib/named-stack.mjs";
import { addresses, ensureNetwork, freePort, startSupabase, writeStack } from "./lib/stack.mjs";
import { foreignVolumes, noteNewVolumes, volumesOf } from "./lib/volumes.mjs";

const { values } = parseArgs({ options: { name: { type: "string" }, "web-origin": { type: "string" } } });
const stack = namedStack("stack:up", values.name);
const origin = values["web-origin"] ?? "";
if (!/^https?:/.test(origin) || !URL.canParse(origin) || new URL(origin).origin !== origin)
  fail("stack:up: --web-origin must be an origin, such as http://127.0.0.1:4910, without a path or a final slash");
if (!existsSync("node_modules")) fail("stack:up: run npm ci first");

// Stopping half way would leave containers behind: it is noted, and the next step cleans up.
let isInterrupted = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => (isInterrupted = true));
const must = (result) => {
  if (isInterrupted) throw new Error("interrupted");
  if (!result.ok) throw new Error(`${result.name}: ${result.errors.join(" · ")} → ${result.log}`);
};
const reasonOf = (error) =>
  String(error.stderr || error.message)
    .trim()
    .split("\n")[0];

mkdirSync(stack.dir, { recursive: true });
try {
  const foreign = foreignVolumes(stack);
  if (foreign.length > 0)
    fail(`stack:up: ${foreign.join(", ")} was created by another copy of the repo: use another --name`);
} catch (error) {
  fail(`stack:up: Docker does not answer: ${reasonOf(error)}`);
}

let ready;
try {
  // The one of before with this name. It is always born empty.
  must(await removeStack(stack));
  const ports = { "db.port": await freePort(), "db.shadow_port": await freePort(), "api.port": await freePort() };
  writeStack(stack, {
    ...ports,
    "auth.site_url": JSON.stringify(origin),
    "auth.additional_redirect_urls": JSON.stringify([`${origin}/**`]),
  });
  ensureNetwork(stack);
  const volumes = volumesOf(stack);
  const database = await startSupabase(stack.folder, stack);
  noteNewVolumes(stack, volumes);
  must(database);

  const { databaseUrl, supabaseUrl, publishableKey } = addresses(stack);
  writeFileSync(stack.config, configOf());
  completeDevVars(stack.vars, {
    DATABASE_URL: databaseUrl,
    AUTH_ISSUER: `${supabaseUrl}/auth/v1`,
    WEB_ORIGINS: origin,
  });
  const apiUrl = `http://127.0.0.1:${await freePort()}`;
  const state = await startApi({ url: apiUrl, pid: stack.pid, log: stack.log, config: stack.config });
  if (state !== "ready") throw new Error(`the API is not ready (${state}) → ${stack.log}`);
  must({ ok: true });
  ready = JSON.stringify({ apiUrl, supabaseUrl, publishableKey });
  writeFileSync(stack.addresses, `${ready}\n`);
} catch (error) {
  console.error(`ERROR stack:up: ${reasonOf(error)}`);
  const removed = await removeStack(stack);
  if (!removed.ok) console.error(`ERROR stack:up: and it could not be removed: npm run stack:down → ${removed.log}`);
  process.exit(1);
}
console.log(ready);
process.exit(0);
