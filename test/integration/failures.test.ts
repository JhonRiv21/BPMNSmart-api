import { afterEach, describe, expect, it } from "vitest";
import { DatabaseUnavailableError } from "../../src/platform/db/database.ts";
import { createPostgresDatabase } from "../../src/platform/db/postgres-database.ts";
import { database, databaseUrl, startWorker } from "./stack.ts";

let restore: () => Promise<void> | void = () => undefined;
afterEach(async () => {
  await restore();
  restore = () => undefined;
});

// The Worker's own log tells how the failure was classed: the answer of /health is the same for any of them.
const loggedOn = async (variables: Record<string, string> = {}) => {
  const worker = await startWorker(variables);
  try {
    await fetch(new URL("/health", worker.url));
    return JSON.stringify(worker.server.getLogs());
  } finally {
    await worker.server.close();
  }
};
const at = (change: (url: URL) => void) => {
  const url = new URL(databaseUrl);
  change(url);
  return { DATABASE_URL: url.href };
};

describe("what counts as the database being unavailable", () => {
  it("switched off", async () => {
    restore = () => database.start();
    database.stop();
    expect(await loggedOn()).toContain("DatabaseUnavailableError");
  });

  it("connected and mute", async () => {
    restore = () => {
      database.unfreeze();
    };
    database.freeze();
    expect(await loggedOn()).toContain("DatabaseUnavailableError");
  });

  it.each([
    ["with another password", at((url) => (url.password = "wrong"))],
    ["without that database", at((url) => (url.pathname = "/nowhere"))],
    ["on a port where nobody listens", at((url) => (url.port = "1"))],
  ])("%s", async (_what, variables) => {
    expect(await loggedOn(variables)).toContain("DatabaseUnavailableError");
  });

  it("not a query that is wrong: that error is ours to see", async () => {
    const postgres = createPostgresDatabase({ url: databaseUrl, preparedStatements: true });
    const failure = await postgres.use((sql) => sql`select 1 / ${0}::int`).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "22012" });
    expect(failure).not.toBeInstanceOf(DatabaseUnavailableError);
  });
});

describe("a configuration that is wrong", () => {
  it.each([
    ["WEB_ORIGINS", { WEB_ORIGINS: "*" }],
    ["PREPARED_STATEMENTS", { PREPARED_STATEMENTS: "hunter2" }],
  ])("%s: every route answers our error, and the log names the variable alone", async (variable, variables) => {
    const worker = await startWorker(variables);
    try {
      for (const route of ["/health", "/nowhere"]) {
        const response = await fetch(new URL(route, worker.url));
        expect(response.status).toBe(500);
        expect(await response.text()).toBe('{"error":"internal_error"}');
      }
      expect((await worker.server.getWorker().scheduled({ cron: "17 6 * * *" })).outcome).toBe("exception");
      const logs = JSON.stringify(worker.server.getLogs());
      expect(logs).toContain("invalid_configuration");
      expect(logs).toContain(variable);
      expect(logs).not.toMatch(/hunter2|wildcards/);
    } finally {
      await worker.server.close();
    }
  });
});
