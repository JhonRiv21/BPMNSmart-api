import { listDurableObjectIds } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { ask, ONE, rooms } from "./client.ts";

// Alone in its file: the storage is isolated per file, so any room listed here was created by a rejected request.
describe("what does not get into a room", () => {
  const upgrade = { upgrade: "websocket" };

  it.each(["1", "not-a-uuid", `${ONE}0`, "%00", "..%2Fhealth"])("the id %s", async (id) => {
    const response = await ask(id, upgrade);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_request" });
    expect(await listDurableObjectIds(rooms)).toEqual([]);
  });

  it("a request that is not a WebSocket", async () => {
    const response = await ask(ONE);
    expect(response.status).toBe(426);
    expect(await response.json()).toEqual({ error: "upgrade_required" });
    expect(await listDurableObjectIds(rooms)).toEqual([]);
  });

  it.each(["https://evil.example", "null"])("a page of the origin %s", async (origin) => {
    const response = await ask(ONE, { ...upgrade, origin });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "origin_not_allowed" });
    expect(await listDurableObjectIds(rooms)).toEqual([]);
  });
});
