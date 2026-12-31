// Local Postgres through the Supabase CLI. Two stacks that never touch each other: the one of development keeps its
// data; the one of the tests is born empty on each run, and a test may switch it off.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { run } from "./steps.mjs";

export const API_PORT = 4920;
export const INSPECTOR_PORT = 4921;
export const DEV = { project: "bpmnsmart-api", workdir: "." };
export const TEST = { project: "bpmnsmart-api-test", workdir: "logs/integration/stack", port: 4935, shadowPort: 4936 };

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

export const startDatabase = (folder, stack) =>
  run(folder, "database", SUPABASE, ["db", "start", "--network-id", stack.project, ...flags(stack)], { env: ENV });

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

export function databaseUrl(stack) {
  const args = ["status", "-o", "env", ...flags(stack)];
  const text = execFileSync(SUPABASE, args, { ...quiet, env: { ...process.env, ...ENV } });
  const url = /^DB_URL="?([^"\n]+)"?$/m.exec(text)?.[1];
  if (!url || new URL(url).hostname !== "127.0.0.1") throw new Error("the local database has no local address");
  return url;
}

// The test stack is the development one with another name and other ports, and the same migrations.
export function writeTestStack() {
  const target = path.join(TEST.workdir, "supabase");
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync("supabase/migrations", path.join(target, "migrations"), { recursive: true });
  const config = readFileSync("supabase/config.toml", "utf8")
    .replace(/^project_id = .*$/m, `project_id = "${TEST.project}"`)
    .replace(/^port = .*$/m, `port = ${TEST.port}`)
    .replace(/^shadow_port = .*$/m, `shadow_port = ${TEST.shadowPort}`);
  writeFileSync(path.join(target, "config.toml"), config);
}
