import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { database, databaseUrl, query, startWorker, WEB } from "./stack.ts";

let worker: Awaited<ReturnType<typeof startWorker>>;
const health = async (at = worker.url) => {
  const response = await fetch(new URL("/health", at), { headers: { origin: WEB } });
  return { status: response.status, body: await response.text(), headers: response.headers };
};
const UNAVAILABLE = '{"status":"unavailable","component":"database"}';

beforeAll(async () => {
  worker = await startWorker();
});
afterAll(() => worker.server.close());

describe("GET /health with the database on", () => {
  it("[H00-02] says the API is available", async () => {
    const { status, body, headers } = await health();
    expect(status).toBe(200);
    expect(body).toBe('{"status":"ok"}');
    expect(headers.get("access-control-allow-origin")).toBe(WEB);
    expect(headers.get("cache-control")).toBe("no-store");
  });

  it("answers many requests at once", async () => {
    const answers = await Promise.all(Array.from({ length: 20 }, () => health()));
    expect(answers.map((a) => a.status)).toEqual(Array.from({ length: 20 }, () => 200));
  });

  // What Postgres says it received. Without a name is what a pooler in transaction mode needs.
  it.each([
    ["true", false],
    ["false", true],
  ])("with PREPARED_STATEMENTS=%s, the query reaches Postgres without a name: %s", async (value, unnamed) => {
    const other = await startWorker({ PREPARED_STATEMENTS: value });
    try {
      database.logStatements(true);
      const since = database.now();
      // The log is asked for by the second, and the case before may fit in the same one: only what comes after this.
      const mark = crypto.randomUUID();
      const afterMark = () => database.logsSince(since).split(mark).slice(1).join("");
      await expect.poll(() => query(`select '${mark}'`).then(afterMark)).not.toBe("");
      expect((await health(other.url)).status).toBe(200);
      const statement = () => /execute ([^:]+): select 1 as ping/.exec(afterMark())?.[1];
      await expect.poll(statement).toBeDefined();
      expect(statement() === "<unnamed>").toBe(unnamed);
    } finally {
      database.logStatements(false);
      await other.server.close();
    }
  });
});

describe("GET /health with the database failing", () => {
  let restore: () => Promise<void> | void = () => undefined;
  afterEach(async () => {
    await restore();
    restore = () => undefined;
  });

  it("[H00-04] answers 503 with the component and nothing else when the database is switched off", async () => {
    expect((await health()).status).toBe(200);
    restore = () => database.start();
    database.stop();

    const { status, body, headers } = await health();
    expect(status).toBe(503);
    expect(body).toBe(UNAVAILABLE);
    expect(headers.get("cache-control")).toBe("no-store");
    // The web has to be able to read this answer too.
    expect(headers.get("access-control-allow-origin")).toBe(WEB);
    expect(JSON.stringify([...headers])).not.toMatch(/postgres|ECONN|password/i);
    expect(JSON.stringify([...headers])).not.toContain(new URL(databaseUrl).port);

    await database.start();
    expect((await health()).status).toBe(200);
  });

  it("answers within seconds when the database accepts the connection and never speaks", async () => {
    restore = () => {
      database.unfreeze();
    };
    database.freeze();
    const started = Date.now();
    expect(await health()).toMatchObject({ status: 503, body: UNAVAILABLE });
    expect(Date.now() - started).toBeLessThan(8_000);
  });

  it("answers the same when the password is wrong, and neither the answer nor the log repeats it", async () => {
    const url = new URL(databaseUrl);
    url.password = "wrong-hunter2";
    const other = await startWorker({ DATABASE_URL: url.href });
    try {
      expect(await health(other.url)).toMatchObject({ status: 503, body: UNAVAILABLE });
      const logs = JSON.stringify(other.server.getLogs());
      expect(logs).toContain("database_unavailable");
      expect(logs).not.toContain("hunter2");
      expect(logs).not.toContain(url.host);
      expect(logs).not.toContain(url.port);
    } finally {
      await other.server.close();
    }
  });
});
