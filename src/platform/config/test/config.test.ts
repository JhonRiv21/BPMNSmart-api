import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.ts";

const valid = {
  AUTH_AUDIENCE: "authenticated",
  AUTH_ISSUER: "https://project.invalid/auth/v1",
  DATABASE_URL: "postgres://db.invalid/x",
  ROOM_TICKET_SECRET: "n".repeat(32),
  WEB_ORIGINS: "http://127.0.0.1:4910, https://app.example",
};

describe("configuration", () => {
  it("reads the origins one by one and prepares statements unless told otherwise", () => {
    expect(loadConfig(valid)).toEqual({
      auth: { issuer: valid.AUTH_ISSUER, audience: "authenticated" },
      databaseUrl: valid.DATABASE_URL,
      preparedStatements: true,
      ticketSecrets: [valid.ROOM_TICKET_SECRET],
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

  it.each(["http://project.invalid/auth/v1", "https://project.invalid/auth/v1/", "https://x.invalid/?a=1", "x", ""])(
    "refuses %j as who signs the sessions",
    (AUTH_ISSUER) => {
      expect(() => loadConfig({ ...valid, AUTH_ISSUER })).toThrow(/AUTH_ISSUER/);
    },
  );

  it("does not start without knowing for whom the sessions are", () => {
    expect(() => loadConfig({ ...valid, AUTH_AUDIENCE: "" })).toThrow("AUTH_AUDIENCE is missing");
  });

  it("takes the secret before the current one, and neither when it is short", () => {
    const [ROOM_TICKET_SECRET, previous] = [valid.ROOM_TICKET_SECRET, "p".repeat(32)];
    expect(loadConfig({ ...valid, ROOM_TICKET_SECRET_PREVIOUS: previous }).ticketSecrets).toEqual([
      ROOM_TICKET_SECRET,
      previous,
    ]);
    for (const name of ["ROOM_TICKET_SECRET", "ROOM_TICKET_SECRET_PREVIOUS"])
      expect(() => loadConfig({ ...valid, [name]: "hunter2" })).toThrow(`${name} must have at least 32 characters`);
    expect(() => loadConfig({ ...valid, ROOM_TICKET_SECRET: "" })).toThrow("ROOM_TICKET_SECRET is missing");
  });

  it("names the variable that is wrong and never its value", () => {
    expect(() => loadConfig({ WEB_ORIGINS: valid.WEB_ORIGINS })).toThrow("DATABASE_URL is missing");
    expect(() => loadConfig({ ...valid, PREPARED_STATEMENTS: "hunter2" })).toThrow(
      "PREPARED_STATEMENTS must be true or false",
    );
  });
});
