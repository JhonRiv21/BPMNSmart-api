import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const worker = (exports as unknown as { default: Fetcher }).default;

describe("the API as it is served", () => {
  it.each(["/health", "/rooms/7d9f3c1e-0b52-4c1a-9a57-3f0c2f4b1a01"])("%s does not take POST", async (path) => {
    const response = await worker.fetch(`http://api.test${path}`, { method: "POST" });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
    expect(await response.json()).toEqual({ error: "method_not_allowed" });
  });

  it("a path nobody serves is a 404", async () => {
    const response = await worker.fetch("http://api.test/nowhere", { method: "POST" });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
  });
});
