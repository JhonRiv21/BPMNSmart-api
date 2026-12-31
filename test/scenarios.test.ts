import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run, tempRepo } from "./temp-repo.ts";

let repo: ReturnType<typeof tempRepo>;
beforeEach(() => {
  repo = tempRepo(["scripts/scenarios.mjs", "scripts/built-scenarios.mjs"]);
});
afterEach(() => repo.remove());

const LIST = JSON.stringify({
  scenarios: [
    { id: "H00-01", story: "H00", repos: ["web"] },
    { id: "H00-04", story: "H00", repos: ["api"] },
    { id: "H00-05", story: "H00", repos: ["web", "api"] },
  ],
});

describe("list of scenarios", () => {
  const scenarios = (order: string, from = "stories") =>
    run(repo.dir, "node", ["scripts/scenarios.mjs", order], { env: { BPMNSMART_HARNESS_DIR: from } });
  beforeEach(() => {
    repo.write("stories/escenarios.json", LIST);
    repo.write("progress/.keep", "");
  });

  it("is copied from the stories, and then it matches", () => {
    expect(scenarios("check").status).toBe(1);
    expect(scenarios("sync").status).toBe(0);
    expect(scenarios("check").status).toBe(0);
  });

  it("stops being valid when the copy is edited or the stories change", () => {
    scenarios("sync");
    repo.write("progress/scenarios.json", LIST.replace('["api"]', '["web"]'));
    expect(scenarios("check").out).toMatch(/^ERROR scenarios: .*edited by hand/);
    scenarios("sync");
    repo.write("stories/escenarios.json", LIST.replace("H00-05", "H00-06"));
    expect(scenarios("check").status).toBe(1);
  });

  it("is only read where the stories are not present, as in a clean clone", () => {
    scenarios("sync");
    expect(scenarios("check", "nowhere").status).toBe(0);
    repo.write("progress/scenarios.json", "{");
    expect(scenarios("check", "nowhere").status).toBe(1);
  });
});

describe("scenarios marked as built", () => {
  interface Result {
    title: string;
    status: string;
  }
  const check = (built: string[], tests: Result[], source = "") => {
    repo.write("progress/scenarios.json", LIST);
    repo.write("progress/built.json", JSON.stringify({ built }));
    repo.write("test/a.test.ts", source);
    repo.write("unit.json", JSON.stringify({ testResults: [] }));
    repo.write(
      "integration.json",
      JSON.stringify({ testResults: [{ name: `${repo.dir}/test/a.test.ts`, assertionResults: tests }] }),
    );
    return run(repo.dir, "node", ["scripts/built-scenarios.mjs", "unit.json", "integration.json"]);
  };
  const passed = { title: "[H00-04] answers 503", status: "passed" };

  it("count when a test with their key ran and passed", () => {
    const { status, all } = check(["H00-04"], [passed]);
    expect(status, all).toBe(0);
  });

  it.each<[string, string[], Result[], string?]>([
    ["no test has the key", ["H00-04"], [{ title: "answers 503", status: "passed" }]],
    ["the key is not at the start", ["H00-04"], [{ title: "answers [H00-04]", status: "passed" }]],
    ["the test was skipped", ["H00-04"], [{ ...passed, status: "skipped" }]],
    ["the test was left for later", ["H00-04"], [{ ...passed, status: "todo" }]],
    ["the test failed", ["H00-04"], [{ ...passed, status: "failed" }]],
    ["one of its two tests failed", ["H00-04"], [passed, { ...passed, status: "failed" }]],
    ["the test is expected to fail", ["H00-04"], [passed], "it.fails()"],
    ["the scenario belongs to the web", ["H00-01"], [{ title: "[H00-01] canvas", status: "passed" }]],
    ["the scenario does not exist", ["H99-01"], []],
    ["a test names a scenario that does not exist", [], [{ title: "[H99-01] x", status: "passed" }]],
  ])("do not count when %s", (_why, built, tests, source) => {
    const { status, out } = check(built, tests, source);
    expect(status).toBe(1);
    expect(out).toMatch(/^ERROR built scenarios: /);
  });

  it("do not count without the results of the run", () => {
    check(["H00-04"], [passed]);
    expect(run(repo.dir, "node", ["scripts/built-scenarios.mjs", "unit.json", "missing.json"]).status).toBe(1);
  });
});
