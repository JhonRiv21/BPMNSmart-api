#!/usr/bin/env node
// Which way from a Worker to Supabase works, and what each one costs on Cloudflare. It deploys a Worker of its own,
// measures, deletes everything it created and writes docs/platform-probe.md, without any address or key.
//   npm run platform:probe               on Cloudflare and the hosted project, with .env.platform and `wrangler login`
//   npm run platform:probe -- --rooms    only what it costs a room to wake up: no database, no Hyperdrive
//   npm run platform:probe -- --connections   only counts the connections that are open
//   npm run platform:probe -- --local    a rehearsal against `npm run dev:up`: no account, no CPU, no report
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { eventReader, lineOf, PROBE, readPlatform, redact, secretsOf } from "./lib/platform.mjs";
import { areOurs, connectionsOf, waitForRelease } from "./lib/connections.mjs";
import { createDeployment } from "./lib/probe-deployment.mjs";
import { roomTable, visitRooms } from "./lib/probe-rooms.mjs";
import { addresses, DEV, freePort } from "./lib/stack.mjs";
import { seconds } from "./lib/steps.mjs";

const started = Date.now();
const local = process.argv.includes("--local");
const onlyRooms = process.argv.includes("--rooms");
const DIR = "logs/platform";
const CONFIG = path.join(DIR, "wrangler.json");
const SECRETS = path.join(DIR, "secrets.json");
// Another one only in the tests, which have no account.
const WRANGLER = process.env.PROBE_WRANGLER ?? "node_modules/.bin/wrangler";
const SIZES = [50, 500, 2048];
const IDLE_MS = 20_000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let hidden = [];
const say = (text) => console.log(redact(text, hidden));
const stop = (text) => {
  say(`ERROR platform:probe: ${text}`);
  process.exit(1);
};

mkdirSync(DIR, { recursive: true });
let target;
try {
  if (!onlyRooms) target = local ? localTarget() : readPlatform(parseEnv(readFileSync(".env.platform", "utf8")));
} catch (error) {
  stop(
    error.code === "ENOENT"
      ? "there is no .env.platform: copy .env.platform.example and fill it in"
      : local
        ? "the local Supabase does not answer: run npm run dev:up"
        : error.message,
  );
}
const secret = randomUUID();
hidden = target && !local ? secretsOf(target, [secret]) : [secret];
const account =
  local || !existsSync(".env.platform")
    ? ""
    : (parseEnv(readFileSync(".env.platform", "utf8")).CLOUDFLARE_ACCOUNT_ID?.trim() ?? "");

function localTarget() {
  const { databaseUrl } = addresses(DEV);
  return { sessionUrl: databaseUrl, transactionUrl: databaseUrl, directUrl: databaseUrl };
}

const environment = {
  ...process.env,
  NO_COLOR: "1",
  CI: "1",
  WRANGLER_HIDE_BANNER: "true",
  WRANGLER_LOG_SANITIZE: "true",
  WRANGLER_WRITE_LOGS: "false",
  ...(account ? { CLOUDFLARE_ACCOUNT_ID: account } : {}),
};
// What it prints only leaves through here, without the values.
const wrangler = (...args) =>
  new Promise((resolve) => {
    // In a group of its own: a Ctrl-C stops this script, which then deletes, and not the command half way.
    const child = spawn(WRANGLER, args, { detached: true, env: environment, stdio: ["ignore", "pipe", "pipe"] });
    let text = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (text += chunk));
    child.on("error", (error) => resolve({ ok: false, text: `error: ${error.code}` }));
    child.on("close", (code) => resolve({ ok: code === 0, text: redact(text, hidden) }));
  });

const children = [];
// Only looks: to know whether something is still holding connections.
if (process.argv.includes("--connections")) {
  const { total, by, all } = await connectionsOf(target.transactionUrl);
  const everyone = all ? `; of everyone, ${all.taken} of ${all.places} places` : "";
  say(`connections of our user: ${total ?? "?"} (${by})${everyone}`);
  process.exit(total === null ? 1 : 0);
}

// Before anything is created.
if (!local) {
  const who = await wrangler("whoami");
  if (!who.ok || /not authenticated/i.test(who.text)) stop("run npx wrangler login first");
}

const keys = await generateKeyPair("ES256");
const session = await new SignJWT({})
  .setProtectedHeader({ alg: "ES256", kid: "probe" })
  .setIssuer("https://issuer.invalid")
  .setAudience("probe")
  .setSubject(randomUUID())
  .setExpirationTime("1h")
  .sign(keys.privateKey);
const values = {
  PROBE_SECRET: secret,
  JWKS: JSON.stringify({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: "probe", alg: "ES256" }] }),
  ...(target ? { POOLER_URL: target.transactionUrl } : {}),
};
const config = {
  name: PROBE,
  main: path.resolve("probe/worker.ts"),
  compatibility_date: /"compatibility_date": "([^"]+)"/.exec(readFileSync("wrangler.jsonc", "utf8"))[1],
  send_metrics: false,
  workers_dev: true,
  durable_objects: { bindings: [{ name: "ROOMS", class_name: "ProbeRoom" }] },
  migrations: [{ tag: "v1", new_sqlite_classes: ["ProbeRoom"] }],
};

async function startLocally() {
  // The rooms of the last rehearsal would still have their documents.
  rmSync(path.join(DIR, ".wrangler"), { recursive: true, force: true });
  if (target)
    config.hyperdrive = ["SESSION", "DIRECT", "TRANSACTION"].map((origin) => ({
      binding: `HYPERDRIVE_${origin}`,
      id: origin.toLowerCase(),
      localConnectionString: target.sessionUrl,
    }));
  writeFileSync(CONFIG, JSON.stringify(config));
  writeFileSync(
    path.join(DIR, ".dev.vars"),
    Object.entries(values)
      .map(([k, v]) => `${k}='${v}'`)
      .join("\n"),
  );
  const port = await freePort();
  const args = [
    "dev",
    "-c",
    CONFIG,
    "--ip",
    "127.0.0.1",
    "--port",
    String(port),
    "--inspector-port",
    String(await freePort()),
  ];
  const log = openSync(path.join(DIR, "dev.log"), "w");
  children.push(spawn(WRANGLER, args, { detached: true, stdio: ["ignore", log, log], env: environment }));
  return `http://127.0.0.1:${port}`;
}

const deployment = createDeployment({
  wrangler,
  config,
  configFile: CONFIG,
  values,
  secretsFile: SECRETS,
  origins: target ? { session: target.sessionUrl, direct: target.directUrl, transaction: target.transactionUrl } : {},
  say,
});
let leftovers = [];
// One that ended on its own has no group left to stop, and that must not get in the way of the deleting.
function endGroup(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch (error) {
    if (error.code !== "ESRCH") say(`note  a wrangler of this run could not be stopped: ${error.code}`);
  }
}
async function cleanUp() {
  for (const child of children.splice(0)) endGroup(child);
  leftovers = await deployment.cleanUp();
}
const sayWhatIsLeft = () =>
  say(leftovers.length === 0 ? "ok    everything created was deleted" : `ERROR ${leftovers.join("; ")}`);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.on(signal, () => {
    say(`ERROR interrupted by ${signal}: deleting what was created`);
    void cleanUp().then(() => {
      sayWhatIsLeft();
      process.exit(1);
    });
  });
// Whatever the way out, nothing stays behind in silence.
process.on("exit", () => {
  const remains = deployment.mayRemain();
  if (remains.length > 0) say(`ERROR it ended before deleting; look for ${remains.join("; ")}`);
});

// Cloudflare tells the CPU of each request only through its log, one JSON object after another.
const cpuOf = new Map();
const events = [];
async function followLog() {
  const tail = spawn(WRANGLER, ["tail", PROBE, "--format", "json", "-c", CONFIG], {
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
    env: environment,
  });
  children.push(tail);
  tail.on("error", (error) => say(`note  the log cannot be followed: ${error.code}`));
  const read = eventReader((event) => {
    events.push(event);
    const url = event.event?.request?.url;
    const id = url && new URL(url).searchParams.get("id");
    if (id) cpuOf.set(id, { cpuMs: event.cpuTime, outcome: event.outcome });
  });
  tail.stdout.on("data", (chunk) => read(String(chunk)));
  await pause(8_000);
}

const results = [];
// Short on purpose: the log of Cloudflare hides from the addresses whatever looks like a long identifier.
let calls = 0;
let base;
async function call(route, { size, body } = {}) {
  const id = `c${(calls += 1)}`;
  const url = `${base}/${route}?id=${id}${size ? `&size=${size}` : ""}`;
  try {
    const response = await fetch(url, {
      method: body ? "PUT" : "GET",
      headers: { "x-probe-secret": secret, "x-session": session },
      signal: AbortSignal.timeout(30_000),
      ...(body ? { body } : {}),
    });
    const isJson = response.headers.get("content-type")?.includes("json");
    const answer = isJson ? await response.json() : { bytes: (await response.arrayBuffer()).byteLength };
    const short = response.ok && !isJson && answer.bytes !== size;
    const databaseMs = answer.databaseMs ?? Number(response.headers.get("x-database-ms") ?? NaN);
    return {
      id,
      status: short ? 599 : response.status,
      ...(Number.isNaN(databaseMs) ? {} : { databaseMs }),
      error: short
        ? "incomplete"
        : answer.error
          ? [answer.error.errorType, answer.error.errorCode].filter(Boolean).join(" ")
          : undefined,
    };
  } catch (error) {
    return { id, status: 0, error: error.name };
  }
}
async function measure(name, route, { times = 10, atOnce = false, ...options } = {}) {
  const calls = [];
  if (atOnce) calls.push(...(await Promise.all(Array.from({ length: times }, () => call(route, options)))));
  else for (let i = 0; i < times; i += 1) calls.push(await call(route, options));
  results.push({ name, calls });
  return calls.every((c) => c.status >= 200 && c.status < 300);
}

// Two connections to the same room, a silence long enough to hibernate, and then: is it another life of the object,
// with the same sockets, and does it still relay?
const connect = (room) =>
  new Promise((resolve, reject) => {
    const socket = new WebSocketWithHeaders(`${base.replace(/^http/, "ws")}/room/${room}`, "bpmnsmart.v1", {
      headers: { "x-probe-secret": secret },
    });
    socket.binaryType = "arraybuffer";
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
  });
// The awareness of somebody with nothing to say: the one message a room passes on and does not keep.
const AWARENESS = [1, 6, 1, 7, 1, 2, 123, 125];
async function hibernation() {
  const open = () => connect("00000000-0000-4000-8000-000000000000");
  const next = (socket, isIt) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no answer")), 15_000);
      socket.on("message", (data, isBinary) => {
        const message = isBinary ? new Uint8Array(data).join() : String(data);
        if (!isIt(message, isBinary)) return;
        clearTimeout(timer);
        resolve(message);
      });
    });
  try {
    const [a, b] = [await open(), await open()];
    const ask = async () => {
      const answer = next(a, (_message, isBinary) => !isBinary);
      a.send("who");
      return answer;
    };
    const before = await ask();
    await pause(IDLE_MS);
    const after = await ask();
    const relayed = next(b, (message) => message === AWARENESS.join());
    a.send(new Uint8Array(AWARENESS));
    const works = Boolean(await relayed);
    a.close();
    b.close();
    return `${before === after ? "**No.** The object stayed in memory" : "**Yes.** The object left memory and came back"} after ${IDLE_MS / 1000} s of silence; both connections ${works ? "were still open and relaying" : "stopped relaying"}.`;
  } catch (error) {
    return `**It could not be told**: ${error.code ?? error.message}.`;
  }
}
const { WebSocket: WebSocketWithHeaders } = await import("ws");

// The last one without Hyperdrive in between.
const ROUTES = [
  ["session", "Hyperdrive → session pooler"],
  ["direct", "Hyperdrive → direct connection"],
  ["transaction", "Hyperdrive → transaction pooler, `prepare: false`"],
  ["pooler", "TCP → transaction pooler, `prepare: false`"],
];
// Who else is connected does not matter in the rehearsal, and the tests have nobody to ask.
const watches = !local && !onlyRooms && !process.env.PROBE_WRANGLER;
const look = () => connectionsOf(target.transactionUrl);
const releases = [];
let finished = false;
let before = { total: null, by: "" };
let room = "";
let visits = [];
try {
  if (watches) before = await look();
  for (let attempt = 0; attempt < 60 && areOurs(before.by); attempt += 1) {
    if (attempt === 0) say(`note  an earlier run still holds connections (${before.by}): waiting for them to go`);
    await pause(30_000);
    before = await look();
  }
  if (watches) say(`note  connections of our user before starting: ${before.total ?? "?"} (${before.by})`);
  if (local) base = await startLocally();
  else {
    base = await deployment.deploy();
    hidden.push(new URL(base).hostname);
  }
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if ((await call("nothing")).status === 200) break;
    await pause(1000);
  }
  say(`ok    the probe answers (${seconds(Date.now() - started)})`);
  if (!local) await followLog();

  if (onlyRooms) {
    say("note  the rooms have to fall asleep several times: some 4 minutes");
    visits = await visitRooms(connect);
    for (const visit of visits) say(`ok    ${visit}`);
    if (!local) await pause(15_000);
    finished = local || events.length > 0;
  } else await measureRoutes();
} catch (error) {
  say(`ERROR ${error.message}`);
} finally {
  await cleanUp();
  sayWhatIsLeft();
}

async function measureRoutes() {
  // The room waits on its own while the rest is measured.
  const waiting = hibernation();
  await measure("Nothing: the cost of answering", "nothing");
  await measure("Checking a session", "token");
  for (const [route, label] of ROUTES) {
    if (deployment.refused[route]) continue;
    await measure(`${label}: first query`, `${route}/ping`, { times: 1 });
    // One that does not even answer a query is not worth the wait.
    if (await measure(`${label}: next ones`, `${route}/ping`, { times: route === "pooler" ? 5 : 30 })) {
      for (const times of [20, 50])
        await measure(`${label}: ${times} at once`, `${route}/ping`, { times, atOnce: true });
      for (const kb of SIZES) {
        const size = kb * 1024;
        await measure(`${label}: save ${kb} KB`, `${route}/save`, { times: 10, body: new Uint8Array(size).fill(0xab) });
        await measure(`${label}: read ${kb} KB`, `${route}/read`, { times: 10, size });
      }
      await measure(`${label}: 20 at once again`, `${route}/ping`, { times: 20, atOnce: true });
    }
    if (route === "pooler" || !watches) continue;
    const open = await look();
    const deleted = await deployment.deleteOrigin(route);
    const { from, to, seconds: took } = await waitForRelease(look, before.total ?? 0);
    const text = `${label}: ${open.total ?? "?"} open while in use, ${from ?? "?"} just after deleting it${deleted ? "" : " (it could not be deleted)"}, ${took === null ? `still ${to ?? "?"} after 25 minutes` : `back to ${to} in ${took} s`}`;
    releases.push(text);
    say(`ok    ${text}`);
  }
  room = await waiting;
  if (!local) await pause(15_000);
  // Without any of them there is nothing to compare, and the report that there is stays.
  const answered = results.filter(
    ({ name, calls }) => name.includes("next ones") && calls.every((c) => c.status === 200),
  );
  finished = answered.length > 0;
  if (!finished)
    say("ERROR no way to the database worked: there is no report, and what was measured is only shown here");
}

// The rooms on their own: another report, and nothing of the rest.
function reportRooms() {
  const table = roomTable(events);
  say(table);
  if (finished && !local)
    writeFileSync(
      "docs/platform-rooms.md",
      redact(
        `# Platform probe: what it costs a room to wake up

What \`npm run platform:probe -- --rooms\` measured on Cloudflare (free plan) with the room of the API and no database behind, on ${new Date().toISOString().slice(0, 10)}. Generated: run it again instead of editing it.

The documents are made of small objects, like a diagram. "Asleep" means that the object had left memory, so the event also paid for loading the document. "CPU" is what Cloudflare reported for that event. What encoding and saving cost is in the rows of the alarm.

${table}

${visits.map((visit) => `- ${visit}.`).join("\n")}

## What was left behind

${leftovers.length === 0 ? "Nothing: the Worker was deleted with its rooms." : leftovers.join("\n")}
`,
        hidden,
      ),
    );
  end("docs/platform-rooms.md");
}

for (const { calls } of results)
  for (const c of calls) {
    const seen = cpuOf.get(c.id);
    if (typeof seen?.cpuMs === "number") c.cpuMs = seen.cpuMs;
    if (seen && seen.outcome !== "ok") c.error = [c.error, seen.outcome].filter(Boolean).join(" ");
  }
if (onlyRooms) reportRooms();
const table = ["| What | Answered | Database, ms | CPU, ms |", "|---|---|---|---|", ...results.map(lineOf)].join("\n");
say(table);
say(`Hibernation: ${room}`);
if (finished && !local) {
  const seen = results.flatMap((r) => r.calls).filter((c) => c.cpuMs !== undefined).length;
  const report = `# Platform probe

What \`npm run platform:probe\` measured on Cloudflare (free plan) against a hosted Supabase project, on ${new Date().toISOString().slice(0, 10)}. Generated: run it again instead of editing it. What was seen by hand, and what is concluded from it, is in \`docs/platform-notes.md\`; what was decided, in \`docs/decisions.md\`.

Each cell is the median and the worst; for the CPU, with how many requests it comes from, because the log does not bring them all. "Database" is the time the Worker waited for the query, connection included. "CPU" is what Cloudflare reported for the request (${seen} of ${results.flatMap((r) => r.calls).length} came in its log); the free plan allows 10 ms. Saving and reading send the bytes to the database and back without storing them.

${table}

Every Hyperdrive configuration was limited to 10 connections to its origin.${Object.entries(deployment.refused)
    .map(([origin, why]) => ` **${origin}** could not be created: ${why}`)
    .join("")}

## How long the connections take to go

Connections of our user that Postgres counted, ${before.total ?? "?"} before starting.

${releases.map((text) => `- ${text}.`).join("\n")}

## Does a room hibernate on the free plan?

${room}

## What it does not prove

- **Who is on the other side of the database.** Supabase signs the certificate of its pooler with an authority of its own. Hyperdrive was created without asking for a check, so it encrypts and trusts whoever answers. To check it, the certificate of the project goes to Cloudflare and the configuration asks for \`verify-full\`: https://developers.cloudflare.com/hyperdrive/configuration/tls-ssl-certificates-for-hyperdrive/. Plain TCP is always checked by Workers against the public authorities, and there is no way to add one.
- **A cold start in general.** "First query" is one sample.

## What was left behind

${leftovers.length === 0 ? "Nothing: the Worker and the Hyperdrive configurations were deleted, and nothing was written to the database." : leftovers.join("\n")}
`;
  writeFileSync("docs/platform-probe.md", redact(report, hidden));
}
end("docs/platform-probe.md");

function end(report) {
  rmSync(path.join(DIR, ".dev.vars"), { force: true });
  const isGood = finished && leftovers.length === 0;
  const where = finished && !local ? ` → ${report}` : "";
  console.log(`${isGood ? "ok   " : "ERROR"} platform:probe${where} (${seconds(Date.now() - started)})`);
  process.exit(isGood ? 0 : 1);
}
