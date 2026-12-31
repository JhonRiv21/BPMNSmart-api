import { describe, expect, it, vi } from "vitest";
import { createApp, refuseOtherMethods } from "../app.ts";

const WEB = "http://127.0.0.1:4910";
const setup = () => {
  const logger = { info: vi.fn(), error: vi.fn() };
  const app = createApp({ webOrigins: [WEB, "http://127.0.0.1:4911"], logger });
  return { app, logger };
};

describe("errors of the API", () => {
  it("an unexpected failure answers a code, and neither the body nor the log carries the detail", async () => {
    const { app, logger } = setup();
    app.get("/things/:id", () => {
      throw Object.assign(new Error("password hunter2 at db.internal"), { query: "select secret" });
    });
    const response = await app.request("/things/42");
    expect(response.status).toBe(500);
    expect(await response.text()).toBe('{"error":"internal_error"}');
    expect(logger.error.mock.calls).toEqual([["unhandled_error", { route: "/things/:id", errorType: "Error" }]]);
  });

  it("an unknown route answers a code", async () => {
    const response = await setup().app.request("/nowhere");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
  });
});

describe("a method a path does not have", () => {
  it("answers 405 and the ones it has; an unknown path is still a 404", async () => {
    const { app } = setup();
    app.get("/things/:id", (c) => c.text("one"));
    app.delete("/things/:id", (c) => c.text("gone"));
    refuseOtherMethods(app);
    const response = await app.request("/things/42", { method: "POST" });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("DELETE, GET, HEAD, OPTIONS");
    expect(await response.json()).toEqual({ error: "method_not_allowed" });
    expect((await app.request("/things/42")).status).toBe(200);
    expect((await app.request("/things/42", { method: "DELETE" })).status).toBe(200);
    expect((await app.request("/nowhere", { method: "POST" })).status).toBe(404);
  });
});

describe("CORS", () => {
  const allowedFor = async (origin?: string) => {
    const { app } = setup();
    app.get("/x", (c) => c.text("x"));
    const response = await app.request("/x", origin ? { headers: { origin } } : {});
    return response.headers.get("access-control-allow-origin");
  };

  it.each([WEB, "http://127.0.0.1:4911"])("lets %s read the answer", async (origin) => {
    expect(await allowedFor(origin)).toBe(origin);
  });

  it.each(["http://127.0.0.1:4912", "https://evil.example", "null", undefined])("does not let %s", async (origin) => {
    expect(await allowedFor(origin)).toBeNull();
  });
});
