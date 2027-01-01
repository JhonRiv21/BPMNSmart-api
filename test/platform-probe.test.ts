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
const READ = "const t = p.readPlatform({ SUPABASE_POOLER_URL: process.env.U });";

describe("what the platform probe is given", () => {
  it("one address is enough for every route", () => {
    const { out } = evaluate(`${READ} console.log(JSON.stringify(t));`, { U: pooler() });
    const target = JSON.parse(out) as Record<string, string>;
    const direct = new URL(target["directUrl"] ?? "");
    expect([direct.hostname, direct.port, direct.username]).toEqual(["db.abcdefghij.supabase.co", "5432", "postgres"]);
    expect(new URL(target["sessionUrl"] ?? "").port).toBe("5432");
    expect(new URL(target["transactionUrl"] ?? "").port).toBe("6543");
  });

  it.each([
    ["with symbols, as it was pasted", "?a/b#c@d:e%", "?a/b#c@d:e%"],
    ["already encoded", "%3Fa%2Fb", "?a/b"],
    ["plain", "abc-123", "abc-123"],
  ])("a password %s arrives whole", (_what, password, expected) => {
    const code = `${READ} const u = new URL(t.transactionUrl); console.log(JSON.stringify([decodeURIComponent(u.password), u.port, u.hostname]));
      console.log(p.redact(process.env.U, p.secretsOf(t)));`;
    const [parts = "", hidden] = evaluate(code, { U: pooler({ password }) })
      .out.trim()
      .split("\n");
    expect(JSON.parse(parts)).toEqual([expected, "6543", "aws-0-nowhere.pooler.supabase.com"]);
    expect(hidden).not.toContain(password);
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
    console.log(p.redact([t.sessionUrl, t.transactionUrl, t.directUrl, "https://abcdefghij.supabase.co", "pass p@ss-hunter2",
      "user postgres.abcdefghij at aws-0-nowhere.pooler.supabase.com", "run-secret"].join("\\n"), s));`;
  const { out } = evaluate(code, { U: pooler() });
  expect(out.split("\n").length).toBeGreaterThan(5);
  expect(out).not.toMatch(/hunter2|abcdefghij|nowhere|run-secret/);
});

it("the report tells the calls that failed, and why", () => {
  const calls = [
    { status: 200, databaseMs: 10, cpuMs: 2 },
    { status: 200, databaseMs: 30, cpuMs: 4 },
    { status: 500, error: "DatabaseUnavailableError TLS" },
  ];
  const { out } = evaluate(`console.log(p.lineOf({ name: "x", calls: ${JSON.stringify(calls)} }));`);
  expect(out.trim()).toBe("| x | 2 of 3 (DatabaseUnavailableError TLS) | 20 / 30 | 3 / 4 (2) |");
});

it("knows when an earlier run still holds connections", () => {
  const repo = tempRepo(["scripts/lib/connections.mjs"]);
  repo.write(
    "run.mjs",
    `import { areOurs } from "./scripts/lib/connections.mjs";
     console.log(["pg_net 1", "Supavisor 1, pg_net 1", "pg_net 1, postgres.js 15", "Supavisor 15, pg_net 1"].map(areOurs).join());`,
  );
  const { out } = run(repo.dir, "node", ["run.mjs"]);
  repo.remove();
  expect(out.trim()).toBe("false,false,true,true");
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

it("what the rooms cost is told by size and by whether they were asleep", () => {
  const repo = tempRepo(["scripts/lib"]);
  const event = (line: string, cpuTime: number, outcome = "ok") => ({ logs: [{ message: [line] }], cpuTime, outcome });
  const room = (kilobytes: number) => `00000000-0000-4000-8000-${String(kilobytes).padStart(12, "0")}`;
  const events = [
    event(`probe ${room(2000)} change asleep`, 130),
    event(`probe ${room(2000)} change asleep`, 90, "exceededCpu"),
    event(`probe ${room(50)} alarm awake`, 2),
    event("something else", 900),
    { cpuTime: 800, outcome: "ok" },
  ];
  repo.write(
    "run.mjs",
    `import { roomTable } from "./scripts/lib/probe-rooms.mjs"; console.log(roomTable(${JSON.stringify(events)}));`,
  );
  const { out } = run(repo.dir, "node", ["run.mjs"]);
  repo.remove();
  expect(out.trim().split("\n").slice(2)).toEqual([
    "| 50 KB | Time to save, and it was awake | 1 | 2 / 2 | — |",
    "| 2000 KB | A small change, and the room was asleep | 2 | 110 / 130 | exceededCpu |",
  ]);
});
