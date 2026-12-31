import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { database, databaseUrl, startWorker, WEB } from "./stack.ts";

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
  });

  it("answers many requests at once", async () => {
    const answers = await Promise.all(Array.from({ length: 20 }, () => health()));
    expect(answers.map((a) => a.status)).toEqual(Array.from({ length: 20 }, () => 200));
  });

  it("works without prepared statements, as a pooler in transaction mode needs", async () => {
    const other = await startWorker({ PREPARED_STATEMENTS: "false" });
    try {
      expect((await health(other.url)).status).toBe(200);
    } finally {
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
    // The web has to be able to read this answer too.
    expect(headers.get("access-control-allow-origin")).toBe(WEB);
    expect(JSON.stringify([...headers])).not.toMatch(/postgres|493\d|ECONN|password/i);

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
      expect(logs).not.toMatch(/hunter2|127\.0\.0\.1:4935/);
    } finally {
      await other.server.close();
    }
  });
});
