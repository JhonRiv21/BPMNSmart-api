// The API that dev:up and stack:up leave running. Only the process this repo started is ever stopped.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { freePort } from "./stack.mjs";

export const PID = "logs/dev/api.pid";

const alive = (pid) => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
};

// The number may belong to another program by now, after a restart of the machine.
const isOurs = (pid) => {
  try {
    return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).includes("wrangler");
  } catch {
    return false;
  }
};

// Leaves the API answering at that address, and says "ready" or what it was doing instead.
export async function startApi({ url, pid, log: file, config = "wrangler.jsonc" }) {
  const log = openSync(file, "w");
  const args = ["dev", "--config", config, "--ip", "127.0.0.1", "--port", new URL(url).port];
  const child = spawn("node_modules/.bin/wrangler", [...args, "--inspector-port", String(await freePort())], {
    // Its own group, so that stopping it also stops the workerd it starts.
    detached: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, CI: "1", NO_COLOR: "1", WRANGLER_HIDE_BANNER: "true" },
  });
  child.unref();
  writeFileSync(pid, String(child.pid));
  let exited = false;
  child.on("exit", () => (exited = true));
  let state = "no answer";
  for (let attempt = 0; attempt < 60 && !exited; attempt += 1) {
    try {
      const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(5000) });
      if (response.ok && !exited) return "ready";
      state = `health ${response.status}`;
    } catch {
      state = "no answer";
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return exited ? "it stopped" : state;
}

export async function stopApi(file = PID) {
  if (!existsSync(file)) return false;
  const pid = Number(readFileSync(file, "utf8"));
  rmSync(file);
  if (!Number.isInteger(pid) || pid < 2 || !isOurs(pid)) return false;
  process.kill(-pid, "SIGTERM");
  for (let attempt = 0; attempt < 50 && alive(pid); attempt += 1) await new Promise((r) => setTimeout(r, 100));
  if (alive(pid)) process.kill(-pid, "SIGKILL");
  return true;
}
