import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as } from "./stack.ts";

// The commands as another repo runs them, with two stacks at once.
const ONE = `one-${process.pid}`;
const TWO = `two-${process.pid}`;
const WEB = "http://127.0.0.1:4987";
const command = (script: string, ...args: string[]) =>
  new Promise<{ status: number; stdout: string; stderr: string }>((resolve) => {
    const child = execFile("npm", ["run", "-s", script, "--", ...args], (_error, stdout, stderr) => {
      resolve({ status: child.exitCode ?? -1, stdout, stderr });
    });
  });
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", stdio: "pipe" }).trim();
const project = (name: string) => `bpmnsmart-api-stack-${name}`;
const label = (name: string) => `label=com.supabase.cli.project=${name}`;
// What Docker has of a project: containers, volumes and network.
const traces = (name: string) =>
  [
    docker("ps", "-aq", "--no-trunc", "--filter", label(name)),
    docker("volume", "ls", "-q", "--filter", label(name)),
    docker("network", "ls", "-q", "--filter", `name=^${name}$`),
  ].filter(Boolean);

interface Addresses {
  apiUrl: string;
  supabaseUrl: string;
  publishableKey: string;
}
const health = async ({ apiUrl }: Addresses) => {
  const response = await fetch(`${apiUrl}/health`, { headers: { origin: WEB } });
  return [response.status, response.headers.get("access-control-allow-origin")];
};

describe("stack:up and stack:down", () => {
  let development: string[];
  let ups: Awaited<ReturnType<typeof command>>[];
  let [one, two] = [{} as Addresses, {} as Addresses];

  beforeAll(async () => {
    development = traces("bpmnsmart-api");
    ups = await Promise.all([ONE, TWO].map((name) => command("stack:up", "--name", name, "--web-origin", WEB)));
    [one, two] = ups.map(({ stdout }) => JSON.parse(stdout || "{}") as Addresses) as [Addresses, Addresses];
  }, 180_000);
  afterAll(async () => {
    for (const name of [ONE, TWO]) {
      await command("stack:down", "--name", name);
      rmSync(`logs/stacks/${name}`, { recursive: true, force: true });
    }
  }, 120_000);

  it("say where each thing is on one line, and the same in a file", () => {
    for (const [i, name] of [ONE, TWO].entries()) {
      expect(ups[i]).toMatchObject({ status: 0, stderr: "" });
      expect(ups[i]?.stdout).toMatch(/^\{.*\}\n$/);
      expect(Object.keys(JSON.parse(ups[i]?.stdout ?? "") as object)).toEqual([
        "apiUrl",
        "supabaseUrl",
        "publishableKey",
      ]);
      expect(readFileSync(`logs/stacks/${name}/stack.json`, "utf8")).toBe(ups[i]?.stdout);
    }
    expect(one.apiUrl).not.toBe(two.apiUrl);
    expect(one.supabaseUrl).not.toBe(two.supabaseUrl);
  });

  it("let the web in, and nobody else", async () => {
    expect([await health(one), await health(two)]).toEqual([
      [200, WEB],
      [200, WEB],
    ]);
    const other = await fetch(`${one.apiUrl}/health`, { headers: { origin: "http://127.0.0.1:4910" } });
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
    // Where Auth sends people back: to the page that asked, if it is of the web.
    const back = async (to: string) => {
      const query = new URLSearchParams({ token: "x", type: "signup", redirect_to: to });
      const response = await fetch(`${one.supabaseUrl}/auth/v1/verify?${query}`, { redirect: "manual" });
      return response.headers.get("location") ?? "";
    };
    expect(await back(`${WEB}/diagrams`)).toMatch(new RegExp(`^${WEB}/diagrams`));
    // Auth takes any port of the same host, so the one that is refused has to be another host.
    expect(await back("http://other.example/diagrams")).toMatch(new RegExp(`^${WEB}(?!/diagrams)`));
  });

  it("take whoever signs up, seed diagrams for them, and share nothing with each other", async () => {
    const signUp = async ({ supabaseUrl, publishableKey }: Addresses) => {
      const response = await fetch(`${supabaseUrl}/auth/v1/signup`, {
        method: "POST",
        headers: { apikey: publishableKey, "content-type": "application/json" },
        body: JSON.stringify({ email: "ana@example.com", password: "long-enough-for-a-test" }),
      });
      expect(response.status).toBe(200);
      const { access_token, user } = (await response.json()) as { access_token: string; user: { id: string } };
      return { token: access_token, id: user.id };
    };
    // The same address in both: two databases.
    const [ana, twin] = [await signUp(one), await signUp(two)];
    const seeded = await command("stack:seed", "--name", ONE, "--owner", ana.id, "--diagrams", "200");
    expect(seeded).toMatchObject({ status: 0 });
    const list = async ({ apiUrl }: Addresses, { token }: { token: string }) =>
      ((await (await as(new URL(apiUrl), token)("GET", "/diagrams")).json()) as { diagrams: { title: string }[] })
        .diagrams;
    const diagrams = await list(one, ana);
    expect(diagrams).toHaveLength(200);
    expect([diagrams[0]?.title, diagrams.at(-1)?.title]).toEqual(["Diagram 1", "Diagram 200"]);
    expect((await as(new URL(one.apiUrl), ana.token)("POST", "/diagrams", {})).status).toBe(409);
    expect(await list(two, twin)).toEqual([]);
    // The session of one is no good in the other.
    expect((await as(new URL(two.apiUrl), ana.token)("GET", "/diagrams")).status).toBe(401);
  });

  it("go away alone, without leaving anything, and development stays as it was", async () => {
    expect(await command("stack:down", "--name", ONE)).toMatchObject({ status: 0 });
    expect(traces(project(ONE))).toEqual([]);
    await expect(fetch(`${one.apiUrl}/health`)).rejects.toThrow();
    expect(existsSync(`logs/stacks/${ONE}/stack.json`)).toBe(false);
    expect(await health(two)).toEqual([200, WEB]);
    expect(await command("stack:down", "--name", TWO)).toMatchObject({ status: 0 });
    expect(traces(project(TWO))).toEqual([]);
    expect(traces("bpmnsmart-api")).toEqual(development);
  });

  it("does not touch a stack of another copy of the repo", async () => {
    const name = `alien-${process.pid}`;
    const volume = `supabase_db_${project(name)}`;
    docker("volume", "create", "--label", `com.supabase.cli.project=${project(name)}`, volume);
    try {
      for (const args of [["stack:down"], ["stack:up", "--web-origin", WEB]] as [string, ...string[]][]) {
        const [script, ...rest] = args;
        const { status, stdout, stderr } = await command(script, "--name", name, ...rest);
        expect([status, stdout]).toEqual([1, ""]);
        expect(stderr).toContain(`ERROR ${script}: ${volume} was`);
      }
      expect(traces(project(name))).toEqual([volume]);
    } finally {
      docker("volume", "rm", volume);
      rmSync(`logs/stacks/${name}`, { recursive: true, force: true });
    }
  });

  it.each([
    [["--web-origin", WEB], "--name must be"],
    [["--name", "../dev", "--web-origin", WEB], "--name must be"],
    [["--name", "x"], "--web-origin must be"],
    [["--name", "x", "--web-origin", `${WEB}/`], "--web-origin must be"],
    [["--name", "x", "--web-origin", "*"], "--web-origin must be"],
  ])("refuses %j, with nothing on the standard output", async (args, message) => {
    const { status, stdout, stderr } = await command("stack:up", ...args);
    expect([status, stdout]).toEqual([1, ""]);
    expect(stderr).toMatch(new RegExp(`^ERROR stack:up: ${message}`));
  });
});
