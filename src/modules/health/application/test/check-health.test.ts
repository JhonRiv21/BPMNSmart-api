import { describe, expect, it, vi } from "vitest";
import { checkHealth } from "../check-health.ts";

describe("health of the API", () => {
  it("is ok when the database answers", async () => {
    const onFailure = vi.fn();
    const database = { ping: () => Promise.resolve(), keepAlive: () => Promise.resolve() };
    expect(await checkHealth(database, onFailure)).toEqual({ status: "ok" });
    expect(onFailure).not.toHaveBeenCalled();
  });

  it("names the component that does not answer and hands the reason over apart", async () => {
    const onFailure = vi.fn();
    const reason = new Error("connection refused at 10.0.0.1");
    const database = { ping: () => Promise.reject(reason), keepAlive: () => Promise.resolve() };
    expect(await checkHealth(database, onFailure)).toEqual({ status: "unavailable", component: "database" });
    expect(onFailure).toHaveBeenCalledWith(reason);
  });
});
