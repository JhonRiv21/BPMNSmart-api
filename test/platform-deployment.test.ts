import { spawn } from "node:child_process";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tempRepo } from "./temp-repo.ts";

// A wrangler without an account: it keeps what exists in a file, and fails where the test says. What the real one prints
// is checked in platform-wrangler.test.ts.
const FAKE = `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2).filter((a, i, all) => a !== "-c" && all[i - 1] !== "-c");
const command = args[0] === "hyperdrive" ? args.slice(0, 2).join(" ") : args[0];
appendFileSync("calls.txt", command + "\\n");
const state = existsSync("cloud.json") ? JSON.parse(readFileSync("cloud.json", "utf8")) : { hyperdrive: {}, worker: false };
const save = () => writeFileSync("cloud.json", JSON.stringify(state));
const fails = (process.env.FAILS ?? "").split(",");
const fail = (text) => { console.error("✘ [ERROR] " + text); process.exit(1); };
if (command === "whoami") fails.includes("whoami") ? console.log("You are not authenticated. Please run wrangler login.") : console.log("ok");
else if (command === "hyperdrive list") {
  if (fails.includes(command)) fail("no answer");
  const rows = Object.entries(state.hyperdrive);
  const cut = (name) => (process.env.LIST === "cut" ? name.slice(0, 12) + "…" : name);
  if (process.env.LIST === "json") console.log(JSON.stringify(rows));
  else {
    console.log("📋 Listing Hyperdrive configs");
    const hidden = (name) => process.env.LIST === "late" && name.startsWith("bpmnsmart-api-probe-d");
    for (const row of [["id", "name"], ...rows.filter(([, name]) => !hidden(name))])
      console.log("│ " + row[0] + " │ " + cut(row[1]) + " │ host │");
  }
} else if (command === "hyperdrive create") {
  if (fails.includes(command)) fail("refused for " + args[args.indexOf("--connection-string") + 1]);
  state.hyperdrive["a".repeat(31) + Object.keys(state.hyperdrive).length] = args[2];
  save();
  console.log("done, in words nobody expected");
} else if (command === "hyperdrive delete") {
  if (fails.includes(command)) fail("no answer");
  delete state.hyperdrive[args[2]];
  save();
} else if (command === "deploy") {
  const secrets = JSON.parse(readFileSync(args[args.indexOf("--secrets-file") + 1], "utf8"));
  if (!secrets.POOLER_URL) fail("no secrets");
  writeFileSync("deploying", "");
  await new Promise((r) => setTimeout(r, Number(process.env.SLOW ?? 0)));
  if (fails.includes("deploy")) fail("could not deploy");
  state.worker = true;
  save();
  writeFileSync("deployed", "");
  if (!fails.includes("address")) console.log("https://probe.invalid.workers.dev");
} else if (command === "delete") {
  if (fails.includes(command)) fail("the route was not found for this token");
  if (!state.worker) fail("This Worker does not exist on your account. [code: 10007]");
  state.worker = false;
  save();
} else if (command === "deployments") {
  if (fails.includes(command)) fail("the route was not found for this token");
  if (!state.worker) fail("This Worker does not exist on your account. [code: 10007]");
  console.log("[]");
} else if (command === "tail") {
  writeFileSync("tail.pid", String(process.pid));
  if (process.env.TAIL === "killed") process.kill(process.pid, "SIGKILL");
  for (let i = 1; i < 1000; i += 1)
    console.log(JSON.stringify({ outcome: "ok", cpuTime: 7, event: { request: { url: "https://x.invalid/?id=c" + i } } }));
  setInterval(() => {}, 1000);
}
`;
// Put before the script, in its own process only: a Worker that answers, no network, and no long waits. With QUIT, it
// ends the script half way as a bug would.
const WORLD = `
import dns from "node:dns";
import { existsSync } from "node:fs";
if (process.argv[1]?.endsWith("platform-probe.mjs")) {
  const wait = globalThis.setTimeout;
  globalThis.setTimeout = (f, ms, ...rest) => wait(f, Math.min(ms ?? 0, 1500), ...rest);
  dns.lookup = (...args) => args.at(-1)(Object.assign(new Error("no network"), { code: "ENOTFOUND" }));
  globalThis.fetch = async (address) => {
    const size = Number(new URL(address).searchParams.get("size"));
    return size
      ? new Response(new Uint8Array(size), { headers: { "x-database-ms": "5" } })
      : Response.json({ ok: true, databaseMs: 5 });
  };
  if (process.env.QUIT) setInterval(() => existsSync("deploying") && process.exit(3), 20);
}
`;
const isAlive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const OTHERS = { ["b".repeat(32)]: "bpmnsmart-api-probe-session-of-someone", ["c".repeat(32)]: "another" };

describe("the platform probe, with a wrangler that has no account", () => {
  let repo: ReturnType<typeof tempRepo>;
  beforeEach(() => {
    repo = tempRepo(["scripts", "package.json", "wrangler.jsonc", "supabase/config.toml"]);
    repo.write("fake/wrangler.mjs", FAKE);
    repo.write("fake/world.mjs", WORLD);
    repo.write("docs/platform-probe.md", "the old one");
    chmodSync(path.join(repo.dir, "fake/wrangler.mjs"), 0o755);
    const address = ["postgresql:/", "/postgres.abcdefghij:hunter2@aws-0-x.pooler.supabase.com:5432/postgres"].join("");
    repo.write(".env.platform", `SUPABASE_POOLER_URL="${address}"\n`);
    repo.write("cloud.json", JSON.stringify({ hyperdrive: OTHERS, worker: false }));
  });
  afterEach(() => repo.remove());

  const file = (name: string) => path.join(repo.dir, name);
  const cloud = () => JSON.parse(readFileSync(file("cloud.json"), "utf8")) as object;
  const calls = () => readFileSync(file("calls.txt"), "utf8").trim().split("\n");
  const start = (env: Record<string, string>) => {
    const child = spawn("node", ["--import", "./fake/world.mjs", "scripts/platform-probe.mjs"], {
      cwd: repo.dir,
      env: { ...process.env, PROBE_WRANGLER: file("fake/wrangler.mjs"), ...env },
    });
    let out = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (out += String(chunk)));
    const ended = new Promise<{ code: number | null; out: string }>((resolve) =>
      child.on("close", (code) => resolve({ code, out })),
    );
    return { child, ended };
  };
  const expectClean = (out: string) => {
    expect(cloud()).toEqual({ hyperdrive: OTHERS, worker: false });
    expect(out).toContain("everything created was deleted");
    expect(existsSync(file("logs/platform/secrets.json"))).toBe(false);
    expect(out).not.toMatch(/hunter2|abcdefghij|pooler\.supabase/);
  };

  it("gets as far as deploying, and deletes everything when that fails", async () => {
    const { code, out } = await start({ FAILS: "deploy" }).ended;
    expect(code).toBe(1);
    expect(calls()).toContain("deploy");
    expect(out).toContain("ERROR the Worker was not deployed: ✘ [ERROR] could not deploy");
    expectClean(out);
  });

  it("deletes the Worker that was deployed even if its address cannot be read", async () => {
    const { out } = await start({ FAILS: "address" }).ended;
    expect(calls()).toContain("delete");
    expectClean(out);
  });

  it("goes on without Hyperdrive when it is refused, and does not repeat the address", async () => {
    const { out } = await start({ FAILS: "hyperdrive create,deploy" }).ended;
    expect(out).toContain("ERROR hyperdrive session: it could not be created");
    expectClean(out);
  });

  it("deletes what an interrupted run left, and nothing with a similar name", async () => {
    repo.write(
      "cloud.json",
      JSON.stringify({ hyperdrive: { ...OTHERS, ["d".repeat(32)]: "bpmnsmart-api-probe-direct" }, worker: false }),
    );
    expectClean((await start({ FAILS: "deploy" }).ended).out);
  });

  it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)("%s half way waits for the command and deletes", async (signal) => {
    const { child, ended } = start({ SLOW: "1500" });
    await expect.poll(() => existsSync(file("deploying")), { timeout: 20_000 }).toBe(true);
    child.kill(signal);
    const { code, out } = await ended;
    // Were the command not waited for, it would create the Worker after the script is gone.
    await expect.poll(() => existsSync(file("deployed")), { timeout: 20_000 }).toBe(true);
    expect(code).toBe(1);
    expect(calls()).toContain("delete");
    expectClean(out);
  });

  it("names what it could not delete", async () => {
    const { code, out } = await start({ FAILS: "address,delete,hyperdrive delete" }).ended;
    expect(code).toBe(1);
    expect(out).toMatch(
      /ERROR still there: the Worker bpmnsmart-api-probe .*; still there: the Hyperdrive configurations bpmnsmart-api-probe/,
    );
    expect(out).not.toContain("everything created was deleted");
  });

  it("measures, writes the report and deletes, with the log still being followed", async () => {
    const { code, out } = await start({}).ended;
    expect(code, out).toBe(0);
    expectClean(out);
    const report = readFileSync(file("docs/platform-probe.md"), "utf8");
    expect(report).toContain("| Hyperdrive → direct connection: 50 at once | 50 of 50 | 5 / 5 | 7 / 7 (50) |");
    expect(report).toContain("Nothing: the Worker and the Hyperdrive configurations were deleted");
    expect(report).not.toMatch(/hunter2|abcdefghij|pooler\.supabase|workers\.dev/);
    const tail = Number(readFileSync(file("tail.pid"), "utf8"));
    await expect.poll(() => isAlive(tail), { timeout: 5_000 }).toBe(false);
  });

  it("deletes even if the one that followed the log was killed", async () => {
    const { code, out } = await start({ TAIL: "killed" }).ended;
    expect(code, out).toBe(0);
    expectClean(out);
  });

  it("names what may remain when it ends without having deleted", async () => {
    const { code, out } = await start({ QUIT: "1", SLOW: "1500" }).ended;
    await expect.poll(() => existsSync(file("deployed")), { timeout: 20_000 }).toBe(true);
    expect(code).toBe(3);
    expect(out).toMatch(/ERROR it ended before deleting; look for the Worker .*; the Hyperdrive configurations/);
  });

  it.each(["json", "cut"])("creates no Hyperdrive when the list cannot be read (%s)", async (LIST) => {
    const { out } = await start({ LIST, FAILS: "deploy" }).ended;
    expect(calls()).not.toContain("hyperdrive create");
    expect(out).toContain("its list is not the table we know");
    expectClean(out);
  });

  it("does not take for deleted what it created and never saw in the list", async () => {
    const { code, out } = await start({ LIST: "late" }).ended;
    expect(code).toBe(1);
    expect(out).toContain("bpmnsmart-api-probe-direct was created and is not in the list");
    expect(out).toContain("ERROR it could not be checked that this is gone: the Hyperdrive configurations");
    expect(out).not.toContain("everything created was deleted");
  });

  it("a deletion that fails with 'not found' is no proof", async () => {
    const still = await start({ FAILS: "address,delete" }).ended;
    expect(still.code).toBe(1);
    expect(still.out).toContain("ERROR still there: the Worker");
    const unknown = await start({ FAILS: "address,delete,deployments" }).ended;
    expect(unknown.code).toBe(1);
    expect(unknown.out).toContain("ERROR it could not be checked that this is gone: the Worker");
  });

  it("without permission for Hyperdrive, says so and goes on with the other route", async () => {
    const { out } = await start({ FAILS: "hyperdrive list,address" }).ended;
    expect(calls()).not.toContain("hyperdrive create");
    expect(calls()).toContain("deploy");
    expect(out).toContain("ERROR hyperdrive: not tried, its configurations cannot be read: ✘ [ERROR] no answer");
    expectClean(out);
  });

  it("without a session, asks for it before creating anything", async () => {
    const { code, out } = await start({ FAILS: "whoami" }).ended;
    expect(code).toBe(1);
    expect(out.trim()).toBe("ERROR platform:probe: run npx wrangler login first");
    expect(calls()).toEqual(["whoami"]);
  });
});
