// Each check of the repo, once: the gate and the separate commands (npm run lint, npm test…) run these same ones.
const BIN = "node_modules/.bin";
const node = (...args) => ({ command: "node", args });
export const REPORTS = { unit: "logs/reports/unit.json", integration: "logs/reports/integration.json" };

const vitest = (...args) => ({ command: `${BIN}/vitest`, args: ["run", ...args] });

export const CHECKS = {
  format: { command: `${BIN}/prettier`, args: ["--check", "."] },
  "format-write": { command: `${BIN}/prettier`, args: ["--write", "--log-level", "warn", "."] },
  hooks: { command: "git", args: ["config", "core.hooksPath", ".githooks"] },
  eslint: { command: `${BIN}/eslint`, args: ["."] },
  boundaries: { command: `${BIN}/depcruise`, args: ["src"] },
  findings: node("scripts/lint-findings.mjs"),
  secrets: node("scripts/secrets.mjs", "repo"),
  scenarios: node("scripts/scenarios.mjs", "check"),
  "types-worker": { command: `${BIN}/tsc`, args: ["-p", "tsconfig.json"] },
  "types-node": { command: `${BIN}/tsc`, args: ["-p", "tsconfig.node.json"] },
  "types-probe": { command: `${BIN}/tsc`, args: ["-p", "probe/tsconfig.json"] },
  openapi: node("scripts/openapi.mjs", "check"),
  unit: vitest(
    ...["--project", "worker", "--project", "harness"],
    ...["--reporter=default", "--reporter=json", `--outputFile.json=${REPORTS.unit}`],
  ),
  // The hooks as git runs them. Apart from the unit tests because the search for secrets needs Docker.
  "git-hooks": vitest("--project", "git-hooks"),
  // Bundles the Worker as a deployment would, without sending it anywhere.
  build: {
    command: `${BIN}/wrangler`,
    args: ["deploy", "--dry-run", "--outdir", "dist"],
    env: { WRANGLER_HIDE_BANNER: "true" },
  },
  integration: node("scripts/test-integration.mjs"),
  "built-scenarios": node("scripts/built-scenarios.mjs", REPORTS.unit, REPORTS.integration),
};
