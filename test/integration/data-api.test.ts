import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as, onceItIsBack, publishableKey, signUp, startWorker, supabaseUrl, type Person } from "./stack.ts";

// The Data API of Supabase, which anyone reaches with the publishable key of the web.
describe("around the API", () => {
  let worker: Awaited<ReturnType<typeof startWorker>>;
  let ana: Person;
  beforeAll(async () => {
    worker = await startWorker();
    ana = await signUp();
    expect((await as(worker.url, ana.token)("POST", "/diagrams", { title: "Secret plan" })).status).toBe(201);
    await onceItIsBack(() => ask("GET", "diagrams"));
  });
  afterAll(() => worker.server.close());

  const ask = (method: string, table: string, headers: Record<string, string> = {}) =>
    fetch(`${supabaseUrl}/rest/v1/${table}`, {
      method,
      headers: { apikey: publishableKey, "content-type": "application/json", ...headers },
      ...(method === "GET" ? {} : { body: "{}" }),
    });

  it("works, so what follows is not a service that is down", async () => {
    expect((await ask("POST", "rpc/nothing")).headers.get("content-type")).toContain("json");
    expect((await fetch(`${supabaseUrl}/auth/v1/health`, { headers: { apikey: publishableKey } })).status).toBe(200);
  });

  it.each(["diagrams", "diagram_contents"])("nobody gets %s, not even their own", async (table) => {
    for (const session of [{}, { authorization: `Bearer ${ana.token}` }])
      for (const [method, profile] of [
        ["GET", {}],
        ["GET", { "accept-profile": "bpmnsmart" }],
        ["POST", { "content-profile": "bpmnsmart" }],
      ] as const) {
        const response = await ask(method, table, { ...session, ...profile });
        expect([404, 406]).toContain(response.status);
        expect(await response.text()).toMatch(/PGRST(?:106|205)/);
      }
  });
});
