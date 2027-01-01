#!/usr/bin/env node
// Which way from a Worker to Supabase works, and what each one costs on Cloudflare. It deploys a Worker of its own,
// measures, deletes everything it created and writes docs/platform-probe.md, without any address or key.
//   npm run platform:probe               on Cloudflare and the hosted project, with .env.platform and `wrangler login`
//   npm run platform:probe -- --local    a rehearsal against `npm run dev:up`: no account, no CPU, no report
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import postgres from "postgres";
import { eventReader, lineOf, PROBE, readPlatform, redact, secretsOf } from "./lib/platform.mjs";
import { addresses, DEV, freePort } from "./lib/stack.mjs";
import { seconds } from "./lib/steps.mjs";

const started = Date.now();
const local = process.argv.includes("--local");
const DIR = "logs/platform";
const CONFIG = path.join(DIR, "wrangler.json");
const SECRETS = path.join(DIR, "secrets.json");
const WRANGLER = "node_modules/.bin/wrangler";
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
  target = local ? localTarget() : readPlatform(parseEnv(readFileSync(".env.platform", "utf8")));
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
hidden = local ? [] : secretsOf(target, [secret]);
const account = local ? "" : (parseEnv(readFileSync(".env.platform", "utf8")).CLOUDFLARE_ACCOUNT_ID?.trim() ?? "");

function localTarget() {
  const { databaseUrl, supabaseUrl } = addresses(DEV);
  const status = execFileSync(
    "node_modules/.bin/supabase",
    ["status", "-o", "env", "--workdir", path.resolve(DEV.workdir)],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  const secretKey = /^SECRET_KEY="?([^"\n]+)"?$/m.exec(status)?.[1];
  return { sessionUrl: databaseUrl, transactionUrl: databaseUrl, dataApiUrl: supabaseUrl, secretKey };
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
function wrangler(...args) {
  try {
    return {
      ok: true,
      text: execFileSync(WRANGLER, args, { encoding: "utf8", env: environment, stdio: ["ignore", "pipe", "pipe"] }),
    };
  } catch (error) {
    return { ok: false, text: redact(`${error.stdout ?? ""}\n${error.stderr ?? ""}`, hidden) };
  }
}
const firstError = (text) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => /error|✘/i.test(line))
    ?.slice(0, 300) ?? "no reason given";

// The functions the HTTP route needs, because the Data API runs no free SQL. Only the secret key may call them.
const FUNCTIONS = [
  ["bpmnsmart_probe_ping()", "int", "select 1"],
  ["bpmnsmart_probe_save(content bytea)", "int", "select octet_length(content)"],
  ["bpmnsmart_probe_read(size int)", "bytea", "select decode(repeat('ab', size), 'hex')"],
];
const SIGNATURES = ["bpmnsmart_probe_ping()", "bpmnsmart_probe_save(bytea)", "bpmnsmart_probe_read(int)"];
async function onDatabase(statements) {
  // Supabase signs its certificate itself: from here it is encrypted and not verified.
  const sql = postgres(target.sessionUrl, {
    max: 1,
    connect_timeout: 15,
    onnotice: () => undefined,
    ...(local ? {} : { ssl: { rejectUnauthorized: false } }),
  });
  try {
    for (const statement of statements) await sql.unsafe(statement);
    return true;
  } catch (error) {
    say(`ERROR database: ${error.code ?? error.constructor.name}`);
    return false;
  } finally {
    await sql.end({ timeout: 2 });
  }
}

const created = { functions: false, hyperdrive: undefined, worker: false };
const children = [];
const leftovers = [];
let cleaned = false;
async function cleanUp() {
  if (cleaned) return;
  cleaned = true;
  rmSync(SECRETS, { force: true });
  for (const child of children) if (child.exitCode === null) process.kill(-child.pid, "SIGTERM");
  const gone = ({ ok, text }) => ok || /\b10007\b|\b10090\b|does not exist|not found/i.test(text);
  if (created.worker && !gone(wrangler("delete", PROBE, "--force", "-c", CONFIG)))
    leftovers.push(`the Worker ${PROBE} (npx wrangler delete ${PROBE})`);
  if (created.hyperdrive && !wrangler("hyperdrive", "delete", created.hyperdrive, "-c", CONFIG).ok)
    leftovers.push(`the Hyperdrive configuration ${PROBE} (npx wrangler hyperdrive list, and delete it by its id)`);
  if (created.functions && !(await onDatabase(SIGNATURES.map((s) => `drop function if exists public.${s}`))))
    leftovers.push("the functions public.bpmnsmart_probe_* of the database");
  say(leftovers.length === 0 ? "ok    everything created was deleted" : `ERROR still there: ${leftovers.join("; ")}`);
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => void cleanUp().then(() => process.exit(1)));

// Before anything is created.
if (!local) {
  const who = wrangler("whoami");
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
  POOLER_URL: target.transactionUrl,
  ...(target.secretKey ? { DATA_API_URL: target.dataApiUrl, DATA_API_KEY: target.secretKey } : {}),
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
  config.hyperdrive = [{ binding: "HYPERDRIVE", id: "local", localConnectionString: target.sessionUrl }];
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
  children.push(spawn(WRANGLER, args, { detached: true, stdio: "ignore", env: environment }));
  return `http://127.0.0.1:${port}`;
}

async function deploy() {
  stop("run npx wrangler login first");
  // Every command is given this file: without it, they would read the one of the API.
  writeFileSync(CONFIG, JSON.stringify(config));
  // What an interrupted run may have left, by its exact name.
  const previous = wrangler("hyperdrive", "list", "-c", CONFIG)
    .text.split("\n")
    .find((line) => line.includes(PROBE));
  const previousId = /[0-9a-f]{32}/.exec(previous ?? "")?.[0];
  if (previousId) wrangler("hyperdrive", "delete", previousId, "-c", CONFIG);

  const hyperdrive = wrangler(
    "hyperdrive",
    "create",
    PROBE,
    "--connection-string",
    target.sessionUrl,
    "--caching-disabled",
    "-c",
    CONFIG,
  );
  created.hyperdrive = hyperdrive.ok ? /config: ([0-9a-f]{32})/.exec(hyperdrive.text)?.[1] : undefined;
  if (created.hyperdrive) config.hyperdrive = [{ binding: "HYPERDRIVE", id: created.hyperdrive }];
  else say(`ERROR hyperdrive: it could not be created: ${firstError(hyperdrive.text)}`);

  writeFileSync(CONFIG, JSON.stringify(config));
  writeFileSync(SECRETS, JSON.stringify(values), { mode: 0o600 });
  created.worker = true;
  const deployed = wrangler("deploy", "-c", CONFIG, "--secrets-file", SECRETS);
  rmSync(SECRETS, { force: true });
  const address = /https:\/\/\S+\.workers\.dev/.exec(deployed.text)?.[0];
  if (!deployed.ok || !address) throw new Error(`the Worker was not deployed: ${firstError(deployed.text)}`);
  hidden.push(new URL(address).hostname);
  return address;
}

// Cloudflare tells the CPU of each request only through its log, one JSON object after another.
const cpuOf = new Map();
async function followLog() {
  const tail = spawn(WRANGLER, ["tail", PROBE, "--format", "json", "-c", CONFIG], {
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
    env: environment,
  });
  children.push(tail);
  const read = eventReader((event) => {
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
async function hibernation() {
  const open = () =>
    new Promise((resolve, reject) => {
      const socket = new WebSocketWithHeaders(`${base.replace(/^http/, "ws")}/room/probe`, {
        headers: { "x-probe-secret": secret },
      });
      socket.binaryType = "arraybuffer";
      socket.once("open", () => resolve(socket));
      socket.once("error", reject);
    });
  const next = (socket) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no answer")), 15_000);
      socket.once("message", (data, isBinary) => {
        clearTimeout(timer);
        resolve(isBinary ? new Uint8Array(data) : String(data));
      });
    });
  try {
    const [a, b] = [await open(), await open()];
    const ask = async () => {
      const answer = next(a);
      a.send("who");
      return answer;
    };
    const before = await ask();
    await pause(IDLE_MS);
    const after = await ask();
    const relayed = next(b);
    a.send(new Uint8Array([4, 2]));
    const works = (await relayed).join() === "4,2";
    a.close();
    b.close();
    return `${before === after ? "**No.** The object stayed in memory" : "**Yes.** The object left memory and came back"} after ${IDLE_MS / 1000} s of silence; both connections ${works ? "were still open and relaying" : "stopped relaying"}.`;
  } catch (error) {
    return `**It could not be told**: ${error.code ?? error.message}.`;
  }
}
const { WebSocket: WebSocketWithHeaders } = await import("ws");

const ROUTES = [
  ["hyperdrive", "(a) Hyperdrive → session pooler"],
  ["pooler", "(b) TCP → transaction pooler, `prepare: false`"],
  ["data-api", "(c) Data API over HTTP, secret key"],
];
let finished = false;
let room = "";
try {
  if (target.secretKey) {
    created.functions = true;
    const ready = await onDatabase([
      ...FUNCTIONS.map(
        ([head, type, body]) =>
          `create or replace function public.${head} returns ${type} language sql as $$ ${body} $$`,
      ),
      ...SIGNATURES.flatMap((s) => [
        `revoke execute on function public.${s} from public, anon, authenticated`,
        `grant execute on function public.${s} to service_role`,
      ]),
      "notify pgrst, 'reload schema'",
    ]);
    if (!ready) say("ERROR the HTTP route will fail: its functions could not be created");
  } else say("note  without SUPABASE_SECRET_KEY the HTTP route is not tried");

  base = local ? await startLocally() : await deploy();
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if ((await call("nothing")).status === 200) break;
    await pause(1000);
  }
  say(`ok    the probe answers (${seconds(Date.now() - started)})`);
  if (!local) await followLog();

  // The room waits on its own while the rest is measured.
  const waiting = hibernation();
  await measure("Nothing: the cost of answering", "nothing");
  await measure("Checking a session", "session");
  for (const [route, label] of ROUTES) {
    if (route === "data-api" && !target.secretKey) continue;
    await measure(`${label}: first query`, `${route}/ping`, { times: 1 });
    const works = await measure(`${label}: next ones`, `${route}/ping`);
    await measure(`${label}: 20 at once`, `${route}/ping`, { times: 20, atOnce: true });
    // One that does not even answer a query is not worth the wait.
    if (!works) continue;
    for (const kb of SIZES) {
      const size = kb * 1024;
      await measure(`${label}: save ${kb} KB`, `${route}/save`, { times: 5, body: new Uint8Array(size).fill(0xab) });
      await measure(`${label}: read ${kb} KB`, `${route}/read`, { times: 5, size });
    }
  }
  room = await waiting;
  if (!local) await pause(8_000);
  finished = true;
} catch (error) {
  say(`ERROR ${error.message}`);
} finally {
  await cleanUp();
}

for (const { calls } of results)
  for (const c of calls) {
    const seen = cpuOf.get(c.id);
    if (typeof seen?.cpuMs === "number") c.cpuMs = seen.cpuMs;
    if (seen && seen.outcome !== "ok") c.error = [c.error, seen.outcome].filter(Boolean).join(" ");
  }
const table = ["| What | Answered | Database, ms | CPU, ms |", "|---|---|---|---|", ...results.map(lineOf)].join("\n");
say(table);
say(`Hibernation: ${room}`);
if (finished && !local) {
  const seen = results.flatMap((r) => r.calls).filter((c) => c.cpuMs !== undefined).length;
  const report = `# Platform probe

What \`npm run platform:probe\` measured on Cloudflare (free plan) against a hosted Supabase project, on ${new Date().toISOString().slice(0, 10)}. Generated: run it again instead of editing it. What was decided with it is in \`docs/decisions.md\`.

Each cell is the median and the worst. "Database" is the time the Worker waited for the query, connection included. "CPU" is what Cloudflare reported for the request (${seen} of ${results.flatMap((r) => r.calls).length} came in its log); the free plan allows 10 ms. Saving and reading send the bytes to the database and back without storing them.

${table}

## Does a room hibernate on the free plan?

${room}

## What was left behind

${leftovers.length === 0 ? "Nothing: the Worker, the Hyperdrive configuration and the functions were deleted." : leftovers.join("\n")}
`;
  writeFileSync("docs/platform-probe.md", redact(report, hidden));
}
rmSync(path.join(DIR, ".dev.vars"), { force: true });
console.log(
  `${finished && leftovers.length === 0 ? "ok   " : "ERROR"} platform:probe${finished && !local ? " → docs/platform-probe.md" : ""} (${seconds(Date.now() - started)})`,
);
process.exit(finished && leftovers.length === 0 ? 0 : 1);
