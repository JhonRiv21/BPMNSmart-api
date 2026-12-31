import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { database, query, startWorker } from "./stack.ts";

let worker: Awaited<ReturnType<typeof startWorker>>;
beforeAll(async () => {
  worker = await startWorker();
});
afterAll(() => worker.server.close());

const run = () => worker.server.getWorker().scheduled({ cron: "17 6 * * *", scheduledTime: new Date() });

// What Postgres itself counted, not what the Worker says it did.
const timesRun = async () => {
  const [row] = await query<{ calls: number }>(
    "select coalesce(sum(calls), 0)::int as calls from extensions.pg_stat_statements where query = 'select now() as keep_alive'",
  );
  return row?.calls;
};

describe("daily query that keeps the database active", () => {
  it("runs on the database each time the trigger fires", async () => {
    const before = (await timesRun()) ?? 0;
    expect((await run()).outcome).toBe("ok");
    expect((await run()).outcome).toBe("ok");
    expect(await timesRun()).toBe(before + 2);
  });

  it("is recorded as failed when the database is off", async () => {
    database.stop();
    try {
      expect((await run()).outcome).toBe("exception");
    } finally {
      await database.start();
    }
  });

  it("is scheduled once a day", () => {
    expect(readFileSync("wrangler.jsonc", "utf8")).toMatch(/"crons": \["\d+ \d+ \* \* \*"\]/);
  });
});
