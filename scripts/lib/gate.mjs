// The gate: every check a block must pass, run in order, with output made for an agent: one line per step, every
// error on a line starting with ERROR, the detail under logs/gate/, and the duration at the end.
// It leaves logs/gate-last.json, which the stop hook reads: a green full gate over the current tree lets a session
// declare its work finished.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { report, run, seconds } from "./steps.mjs";
import { treeHash } from "./tree-hash.mjs";

const LAST = "logs/gate-last.json";

// steps: [{ name, command, args, env?, modes: ["quick", "full"], needs?: [names], together?: boolean }]
export async function runGate(mode, steps) {
  const started = Date.now();
  const failed = [];
  const results = [];
  const execute = async (step) => {
    const blocker = (step.needs ?? []).find((name) => failed.includes(name));
    if (blocker) {
      console.log(`ERROR ${step.name}: skipped, it needs ${blocker}`);
      failed.push(step.name);
      results.push({ name: step.name, ok: false, ms: 0 });
      return;
    }
    const result = await run("gate", step.name, step.command, step.args, { env: step.env });
    if (!report(result)) failed.push(step.name);
    results.push({ name: step.name, ok: result.ok, ms: result.ms });
  };
  const chosen = steps.filter((step) => step.modes.includes(mode));
  while (chosen.length > 0) {
    // Neighbours marked `together` do not depend on each other and run at once.
    const alone = chosen[0].together ? chosen.findIndex((step) => !step.together) : 1;
    await Promise.all(chosen.splice(0, alone === -1 ? chosen.length : alone).map(execute));
  }
  const green = failed.length === 0;
  let commit;
  try {
    commit = execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    commit = null; // no commits yet
  }
  mkdirSync("logs", { recursive: true });
  writeFileSync(
    LAST,
    `${JSON.stringify({ green, mode, treeHash: treeHash(), commit, at: new Date().toISOString(), ms: Date.now() - started, steps: results }, null, 2)}\n`,
  );
  console.log(
    green
      ? `GATE GREEN ${mode} · ${results.length} steps (${seconds(Date.now() - started)})`
      : `ERROR gate ${mode}: ${failed.length} of ${results.length} steps failed: ${failed.join(", ")} (${seconds(Date.now() - started)})`,
  );
  return green;
}
