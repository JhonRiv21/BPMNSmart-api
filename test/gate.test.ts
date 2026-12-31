import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { root, run, tempRepo } from "./temp-repo.ts";

interface LastGate {
  green: boolean;
  mode: string;
  treeHash: string;
}

describe("the gate", () => {
  let repo: ReturnType<typeof tempRepo>;
  beforeAll(() => {
    repo = tempRepo(["scripts/lib", "package.json"]);
  });
  afterAll(() => repo.remove());

  const gate = (mode: string, steps: string) => {
    repo.write(
      "run.mjs",
      `import { runGate } from "./scripts/lib/gate.mjs";\nprocess.exit((await runGate("${mode}", ${steps})) ? 0 : 1);\n`,
    );
    const { status, out } = run(repo.dir, "node", ["run.mjs"]);
    const last = JSON.parse(readFileSync(path.join(repo.dir, "logs/gate-last.json"), "utf8")) as LastGate;
    return { status, lines: out.trim().split("\n"), last };
  };
  const step = (name: string, code: string, modes = '["quick", "full"]') =>
    `{ name: "${name}", command: "node", args: ["-e", ${JSON.stringify(code)}], modes: ${modes} }`;

  it("green: a line per step, how long it took, and the record the stop hook reads", () => {
    const { status, lines, last } = gate("full", `[${step("one", "")}, ${step("two", "")}]`);
    expect(status).toBe(0);
    expect(lines).toEqual([
      expect.stringMatching(/^ok {4}one \(\d+\.\ds\)$/),
      expect.stringMatching(/^ok {4}two \(\d+\.\ds\)$/),
      expect.stringMatching(/^GATE GREEN full · 2 steps \(\d+\.\ds\)$/),
    ]);
    expect(last).toMatchObject({ green: true, mode: "full", treeHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });

  it("red: every error on a line that starts with ERROR, and the noise in the log", () => {
    const broken = step("broken", "console.log('noise'); console.log('ERROR src/a.ts:3 wrong'); process.exit(1)");
    const { status, lines, last } = gate("full", `[${broken}, ${step("after", "")}]`);
    expect(status).toBe(1);
    expect(lines).toEqual([
      "ERROR broken: src/a.ts:3 wrong → logs/gate/broken.log",
      expect.stringMatching(/^ok {4}after/),
      expect.stringMatching(/^ERROR gate full: 1 of 2 steps failed: broken/),
    ]);
    expect(last.green).toBe(false);
  });

  it("a test that passed is not listed as an error because of its name", () => {
    const tests = step("tests", "console.log('✓ says the error'); console.log('× saves'); process.exit(1)");
    expect(gate("full", `[${tests}]`).lines[0]).toBe("ERROR tests: × saves → logs/gate/tests.log");
    expect(gate("full", `[${tests}]`).lines).toHaveLength(2);
  });

  it("a step that dies in silence is red too", () => {
    const { status, lines } = gate("full", `[${step("mute", "process.exit(3)")}]`);
    expect(status).toBe(1);
    expect(lines[0]).toBe("ERROR mute: exited with code 3 → logs/gate/mute.log");
  });

  it("the quick one runs its own steps and is recorded as quick", () => {
    const { lines, last } = gate("quick", `[${step("fast", "")}, ${step("slow", "", '["full"]')}]`);
    expect(lines).toHaveLength(2);
    expect(last).toMatchObject({ green: true, mode: "quick" });
  });

  it("repeats every check of the pre-commit", () => {
    const checks = readFileSync(path.join(root, "scripts/lib/checks.mjs"), "utf8");
    const hook = readFileSync(path.join(root, ".githooks/pre-commit"), "utf8");
    const scripts = [...hook.matchAll(/node (scripts\/[\w-]+\.mjs)/g)].map((m) => m[1] ?? "");
    expect(scripts.length).toBeGreaterThan(3);
    for (const script of scripts) expect(checks).toContain(script);
  });

  it("the quick one leaves out all that needs Docker", () => {
    const source = readFileSync(path.join(root, "scripts/gate.mjs"), "utf8");
    const quick = /const QUICK = \[([^\]]*)\]/.exec(source)?.[1] ?? "";
    expect(quick).toContain('"unit"');
    expect(quick).not.toMatch(/secrets|git-hooks|integration/);
  });
});
