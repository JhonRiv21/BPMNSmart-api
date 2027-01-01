import { describe, expect, it, vi } from "vitest";
import { UnavailableError } from "../../unavailable.ts";
import { createApp, refuseOtherMethods } from "../app.ts";
import { userOf } from "../session.ts";

const WEB = "http://127.0.0.1:4910";
const setup = () => {
  const logger = { info: vi.fn(), error: vi.fn() };
  const app = createApp({
    webOrigins: [WEB, "http://127.0.0.1:4911"],
    logger,
    identify: (authorization) => Promise.resolve(authorization === "Bearer good" ? "someone" : undefined),
    publicRoutes: ["GET /things/:id", "DELETE /things/:id", "GET /x"],
  });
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

describe("the session", () => {
  const withRoute = () => {
    const { app } = setup();
    app.get("/forgotten", (c) => c.text(userOf(c)));
    refuseOtherMethods(app);
    return app;
  };

  it("is asked for on a route nobody listed as public", async () => {
    const response = await withRoute().request("/forgotten", { headers: { origin: WEB } });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
    expect(response.headers.get("cache-control")).toBe("no-store");
    // The web has to read it to know that the session ended.
    expect(response.headers.get("access-control-allow-origin")).toBe(WEB);
  });

  it("tells the route who it is", async () => {
    const response = await withRoute().request("/forgotten", { headers: { authorization: "Bearer good" } });
    expect(await response.text()).toBe("someone");
  });

  it("is not asked for on a path or a method that does not exist", async () => {
    expect((await withRoute().request("/nowhere")).status).toBe(404);
    expect((await withRoute().request("/forgotten", { method: "POST" })).status).toBe(405);
  });

  it("is never made up on a public route", async () => {
    const { app } = setup();
    app.get("/x", (c) => c.text(userOf(c)));
    expect((await app.request("/x")).status).toBe(500);
  });
});

describe("a dependency that does not answer", () => {
  it("is a 503 to retry, and the log says which code", async () => {
    const { app, logger } = setup();
    app.get("/x", () => {
      throw new UnavailableError("db.internal", "ECONNREFUSED");
    });
    const response = await app.request("/x");
    expect(response.status).toBe(503);
    expect(await response.text()).toBe('{"error":"service_unavailable"}');
    expect(logger.error.mock.calls).toEqual([
      ["dependency_unavailable", { route: "/x", errorType: "UnavailableError", errorCode: "ECONNREFUSED" }],
    ]);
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

  it("lets the web send its session and change things", async () => {
    const response = await setup().app.request("/x", {
      method: "OPTIONS",
      headers: { origin: WEB, "access-control-request-method": "PATCH" },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-methods")).toBe("GET,POST,PUT,PATCH,DELETE");
    expect(response.headers.get("access-control-allow-headers")).toBe("Authorization,Content-Type");
  });

  it.each(["http://127.0.0.1:4912", "https://evil.example", "null", undefined])("does not let %s", async (origin) => {
    expect(await allowedFor(origin)).toBeNull();
  });
});
