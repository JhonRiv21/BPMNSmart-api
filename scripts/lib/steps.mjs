// Runs commands for an agent: short output, details under logs/, every error on one line starting with ERROR, and
// the duration at the end. Used by dev:up, test:integration and the gate.
import "./node-version.mjs";
import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

const COLOURS = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

export const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;

// The lines of a log that say what failed. First the ones that already start with ERROR; if none, the ones that
// look like an error.
export function errorsIn(text, max = 8) {
  // ESLint prints the file on its own line and the errors under it: each error line gets its file in front.
  let file = "";
  const lines = text.split("\n").map((raw) => {
    const l = raw.replace(COLOURS, "").trim();
    if (/^\/\S+\.(?:tsx?|[cm]?js)$/.test(l)) file = l.replace(`${process.cwd()}/`, "");
    return /^\d+:\d+\s+error\b/.test(l) ? `${file}:${l}` : l;
  });
  const own = lines.filter((l) => l.startsWith("ERROR"));
  const alike = lines.filter(
    (l) => /\berror\b|\bFAIL\b|✗|×|AssertionError|\[warn\]/i.test(l) && !/^(?:ERROR|✓)/.test(l),
  );
  return (own.length > 0 ? own : alike).slice(0, max).map((l) => l.replace(/^ERROR\s*/, "").slice(0, 300));
}

// Runs a command and keeps all of its output in logs/<folder>/<name>.log. Prints nothing: returns the result.
export function run(folder, name, command, args, options = {}) {
  const dir = path.join("logs", folder);
  mkdirSync(dir, { recursive: true });
  const log = path.join(dir, `${name.replace(/[^a-z0-9-]/gi, "-")}.log`);
  const started = Date.now();
  return new Promise((resolve) => {
    const out = createWriteStream(log);
    const child = spawn(command, args, {
      cwd: options.cwd ?? process.cwd(),
      env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", ...(options.env ?? {}) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.pipe(out, { end: false });
    child.stderr.pipe(out, { end: false });
    child.on("error", (error) => out.write(`ERROR could not run ${command}: ${error.message}\n`));
    child.on("close", (code) => {
      out.end(() => {
        const ok = code === 0;
        const errors = ok ? [] : errorsIn(readFileSync(log, "utf8"));
        resolve({
          name,
          ok,
          ms: Date.now() - started,
          log,
          errors: ok || errors.length > 0 ? errors : [`exited with code ${code}`],
        });
      });
    });
  });
}

// Prints the result of a step on one line, or one ERROR line per failure.
export function report(result) {
  if (result.ok) console.log(`ok    ${result.name} (${seconds(result.ms)})`);
  else for (const e of result.errors) console.log(`ERROR ${result.name}: ${e} → ${result.log}`);
  return result.ok;
}
