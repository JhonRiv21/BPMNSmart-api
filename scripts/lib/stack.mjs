// Local Supabase (Postgres, Auth and the Data API) through its CLI. Two stacks that never touch each other: the one of development keeps its
// data; the one of the tests is born empty on each run, and a test may switch it off.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { run } from "./steps.mjs";

export const API_PORT = 4920;
// The name of the containers, the network and the volume of `dev:up`. A second copy of the repo gives another one in
// BPMNSMART_STACK, or it would work on the data of the first. The prefix is what the guard of the shell knows as ours.
const devProject = process.env.BPMNSMART_STACK ?? "bpmnsmart-api";
if (!/^bpmnsmart-api(?:-[a-z0-9]+)*$/.test(devProject) || devProject.length > 40) {
  console.log("ERROR BPMNSMART_STACK must look like bpmnsmart-api-<name>: lower case, digits and hyphens, 40 at most");
  process.exit(1);
}
export const DEV = { project: devProject, workdir: "logs/dev/stack" };
// Named after the folder, and on ports that are free at that moment: two copies of the repo can run their tests at once.
const folderId = createHash("sha256").update(process.cwd()).digest("hex").slice(0, 8);
export const TEST = { project: `bpmnsmart-api-test-${folderId}`, workdir: "logs/integration/stack" };

export const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const SUPABASE = "node_modules/.bin/supabase";
const ENV = { DO_NOT_TRACK: "1" };
const flags = (stack) => ["--workdir", path.resolve(stack.workdir)];
const quiet = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] };

// The CLI publishes Postgres on every interface, with a password everyone knows. This network ties it to loopback.
export function ensureNetwork(stack) {
  try {
    execFileSync("docker", ["network", "inspect", stack.project], quiet);
  } catch {
    const loopback = "com.docker.network.bridge.host_binding_ipv4=127.0.0.1";
    execFileSync("docker", ["network", "create", "-o", loopback, stack.project], quiet);
  }
}

// Everything it would start on its own and nothing here uses.
const UNUSED = "realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor";
export const startSupabase = (folder, stack) =>
  run(folder, "supabase", SUPABASE, ["start", "-x", UNUSED, "--network-id", stack.project, ...flags(stack)], {
    env: ENV,
  });

export const migrate = (folder, stack) =>
  run(folder, "migrations", SUPABASE, ["migration", "up", ...flags(stack)], { env: ENV });

export async function stopDatabase(folder, stack, { wipe }) {
  const result = await run(folder, "stop", SUPABASE, ["stop", ...(wipe ? ["--no-backup"] : []), ...flags(stack)], {
    env: ENV,
  });
  try {
    execFileSync("docker", ["network", "rm", stack.project], quiet);
  } catch {
    // It was already gone.
  }
  return result;
}

// Where each thing answers, and the key a browser may hold. It leaves out the ones that are secret.
export function addresses(stack) {
  const args = ["status", "-o", "env", ...flags(stack)];
  const text = execFileSync(SUPABASE, args, { ...quiet, env: { ...process.env, ...ENV } });
  const read = (name) => new RegExp(`^${name}="?([^"\\n]+)"?$`, "m").exec(text)?.[1] ?? "";
  const [databaseUrl, supabaseUrl] = ["DB_URL", "API_URL"].map(read);
  for (const url of [databaseUrl, supabaseUrl])
    if (!URL.canParse(url) || new URL(url).hostname !== "127.0.0.1")
      throw new Error("the local Supabase has no local address");
  return { databaseUrl, supabaseUrl, publishableKey: read("PUBLISHABLE_KEY") };
}

// What the CLI reads: supabase/ of this repo, under the name of the stack and with the values that are given, as TOML.
export function writeStack(stack, values = {}) {
  const target = path.join(stack.workdir, "supabase");
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync("supabase/migrations", path.join(target, "migrations"), { recursive: true });
  let section = "";
  const config = readFileSync("supabase/config.toml", "utf8")
    .replace(/^project_id = .*$/m, `project_id = "${stack.project}"`)
    .split("\n")
    .map((line) => {
      section = /^\[([\w.]+)\]/.exec(line)?.[1] ?? section;
      const name = /^(\w+) = /.exec(line)?.[1];
      const value = values[`${section}.${name}`];
      return value === undefined ? line : `${name} = ${value}`;
    })
    .join("\n");
  writeFileSync(path.join(target, "config.toml"), config);
}
