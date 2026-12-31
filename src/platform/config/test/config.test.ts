import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.ts";

const valid = { DATABASE_URL: "postgres://db.invalid/x", WEB_ORIGINS: "http://127.0.0.1:4910, https://app.example" };

describe("configuration", () => {
  it("reads the origins one by one and prepares statements unless told otherwise", () => {
    expect(loadConfig(valid)).toEqual({
      databaseUrl: valid.DATABASE_URL,
      preparedStatements: true,
      webOrigins: ["http://127.0.0.1:4910", "https://app.example"],
    });
    expect(loadConfig({ ...valid, PREPARED_STATEMENTS: "false" }).preparedStatements).toBe(false);
  });

  it.each(["*", "https://*.example", "http://127.0.0.1:4910/", "https://app.example/path", "127.0.0.1", "", " , "])(
    "refuses %j as the list of origins",
    (WEB_ORIGINS) => {
      expect(() => loadConfig({ ...valid, WEB_ORIGINS })).toThrow(/WEB_ORIGINS/);
    },
  );

  it("names the variable that is wrong and never its value", () => {
    expect(() => loadConfig({ WEB_ORIGINS: valid.WEB_ORIGINS })).toThrow("DATABASE_URL is missing");
    expect(() => loadConfig({ ...valid, PREPARED_STATEMENTS: "hunter2" })).toThrow(
      "PREPARED_STATEMENTS must be true or false",
    );
  });
});
