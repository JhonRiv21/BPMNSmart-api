import { describe, expect, it } from "vitest";
import { run, tempRepo } from "./temp-repo.ts";

// Made up, and put together here so that it looks like no real address to the search for secrets.
const PASSWORD = "p%40ss-hunter2";
const pooler = ({
  password = PASSWORD,
  host = "aws-0-nowhere.pooler.supabase.com",
  user = "postgres.abcdefghij",
} = {}) => ["postgresql:/", `/${user}:${password}@${host}:5432/postgres`].join("");

const evaluate = (code: string, env: object = {}) => {
  const repo = tempRepo(["scripts/lib/platform.mjs"]);
  try {
    repo.write("run.mjs", `import * as p from "./scripts/lib/platform.mjs";\n${code}`);
    return run(repo.dir, "node", ["run.mjs"], { env });
  } finally {
    repo.remove();
  }
};
const READ = "const t = p.readPlatform({ SUPABASE_POOLER_URL: process.env.U, SUPABASE_SECRET_KEY: process.env.K });";

describe("what the platform probe is given", () => {
  it("one address is enough for the three routes", () => {
    const { out } = evaluate(`${READ} console.log(JSON.stringify(t));`, { U: pooler(), K: "the-key" });
    const target = JSON.parse(out) as Record<string, string>;
    expect(new URL(target["sessionUrl"] ?? "").port).toBe("5432");
    expect(new URL(target["transactionUrl"] ?? "").port).toBe("6543");
    expect(target).toMatchObject({ dataApiUrl: "https://abcdefghij.supabase.co", secretKey: "the-key" });
  });

  it.each([
    ["nothing", ""],
    ["something else", "hunter2"],
    ["the direct address", pooler({ host: "db.abcdefghij.supabase.co", user: "postgres" })],
    ["another server", pooler({ host: "pooler.supabase.com.evil.example" })],
    ["the placeholder of the dashboard", pooler({ password: "[YOUR-PASSWORD]" })],
  ])("%s is refused without repeating it", (_what, U) => {
    const { out } = evaluate(`try { ${READ} console.log("taken"); } catch (e) { console.log(e.message); }`, { U });
    expect(out).toContain("SUPABASE_POOLER_URL");
    expect(out).not.toMatch(/hunter2|abcdefghij|evil/);
  });
});

it("nothing it was given comes out of it", () => {
  const code = `${READ}
    const s = p.secretsOf(t, ["run-secret"]);
    console.log(p.redact([t.sessionUrl, t.transactionUrl, t.dataApiUrl, t.secretKey, "pass p@ss-hunter2",
      "user postgres.abcdefghij at aws-0-nowhere.pooler.supabase.com", "run-secret"].join("\\n"), s));`;
  const { out } = evaluate(code, { U: pooler(), K: "the-key" });
  expect(out.split("\n").length).toBeGreaterThan(6);
  expect(out).not.toMatch(/hunter2|abcdefghij|nowhere|the-key|run-secret/);
});

it("the report tells the calls that failed, and why", () => {
  const calls = [
    { status: 200, databaseMs: 10, cpuMs: 2 },
    { status: 200, databaseMs: 30, cpuMs: 4 },
    { status: 500, error: "DatabaseUnavailableError TLS" },
  ];
  const { out } = evaluate(`console.log(p.lineOf({ name: "x", calls: ${JSON.stringify(calls)} }));`);
  expect(out.trim()).toBe("| x | 2 of 3 (DatabaseUnavailableError TLS) | 20 / 30 | 3 / 4 |");
});

it("the log is read whole however it is cut", () => {
  const { out } = evaluate(`
    const events = [{ cpuTime: 1, a: { b: [{}] } }, { cpuTime: 2 }, { cpuTime: 3, t: "}" }];
    const text = "Connected to x\\n" + JSON.stringify(events[0], null, 2) + "\\n" + JSON.stringify(events[1]) + "\\n{ noise }\\n" + JSON.stringify(events[2], null, 2) + "\\n";
    for (const size of [1, 7, 1000]) {
      const seen = [];
      const read = p.eventReader((e) => seen.push(e.cpuTime));
      for (let i = 0; i < text.length; i += size) read(text.slice(i, i + size));
      console.log(seen.join());
    }`);
  expect(out.trim().split("\n")).toEqual(["1,2,3", "1,2,3", "1,2,3"]);
});
