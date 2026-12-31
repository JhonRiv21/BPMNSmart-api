// The API that dev:up leaves running. Only the process this repo started is ever stopped.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";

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

export async function stopApi() {
  if (!existsSync(PID)) return false;
  const pid = Number(readFileSync(PID, "utf8"));
  rmSync(PID);
  if (!Number.isInteger(pid) || pid < 2 || !isOurs(pid)) return false;
  process.kill(-pid, "SIGTERM");
  for (let attempt = 0; attempt < 50 && alive(pid); attempt += 1) await new Promise((r) => setTimeout(r, 100));
  if (alive(pid)) process.kill(-pid, "SIGKILL");
  return true;
}
