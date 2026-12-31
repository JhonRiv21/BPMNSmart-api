import { afterEach, describe, expect, it, vi } from "vitest";
import { describeError, logger } from "../logger.ts";

afterEach(() => vi.restoreAllMocks());

describe("logger", () => {
  it("writes one JSON object per line", () => {
    const write = vi.spyOn(console, "log").mockImplementation(() => undefined);
    logger.info("diagram_saved", { diagramId: "d1" });
    expect(write.mock.calls).toEqual([['{"diagramId":"d1","level":"info","event":"diagram_saved"}']]);
  });

  it("describes an error by its class and code, without its message or anything it carries", () => {
    const error = Object.assign(new TypeError("password hunter2 refused by db.invalid"), {
      code: "ECONNREFUSED",
      query: "select 1",
    });
    expect(describeError(error)).toEqual({ errorType: "TypeError", errorCode: "ECONNREFUSED" });
    expect(describeError("hunter2")).toEqual({ errorType: "string" });
  });
});
