#!/usr/bin/env node
// The compiled Worker, inside workerd, against a real Postgres that is born for this run and removed at the end.
// Extra arguments go to Vitest.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { addresses, ensureNetwork, freePort, startSupabase, stopDatabase, TEST, writeStack } from "./lib/stack.mjs";
import { report, run, seconds } from "./lib/steps.mjs";

const started = Date.now();
const RESULTS = "logs/reports/integration.json";
const LOCK = "logs/integration/running.pid";
rmSync(RESULTS, { force: true });
mkdirSync("logs/integration", { recursive: true });

// Two runs at once would pull the database from under each other.
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
if (existsSync(LOCK) && alive(Number(readFileSync(LOCK, "utf8")))) {
  console.log("ERROR test:integration: another run is using the test database; wait for it to finish");
  process.exit(1);
}
writeFileSync(LOCK, String(process.pid));
process.on("exit", () => rmSync(LOCK, { force: true }));

let ok = false;
try {
  writeStack(TEST, {
    "db.port": await freePort(),
    "db.shadow_port": await freePort(),
    "api.port": await freePort(),
  });
  // What an interrupted run may have left.
  await stopDatabase("integration", TEST, { wipe: true });
  ensureNetwork(TEST);
  if (report(await startSupabase("integration", TEST))) {
    const { databaseUrl, supabaseUrl, publishableKey } = addresses(TEST);
    const args = ["run", "--config", "vitest.integration.config.ts", "--reporter=default", "--reporter=json"];
    ok = report(
      await run(
        "integration",
        "tests",
        "node_modules/.bin/vitest",
        [...args, `--outputFile.json=${RESULTS}`, ...process.argv.slice(2)],
        {
          env: {
            TEST_DATABASE_URL: databaseUrl,
            TEST_DATABASE_CONTAINER: `supabase_db_${TEST.project}`,
            TEST_SUPABASE_URL: supabaseUrl,
            TEST_PUBLISHABLE_KEY: publishableKey,
          },
        },
      ),
    );
  }
} catch (error) {
  console.log(
    `ERROR test:integration: ${
      String(error.stderr || error.message)
        .trim()
        .split("\n")[0]
    }`,
  );
} finally {
  const stopped = await stopDatabase("integration", TEST, { wipe: true });
  if (!stopped.ok) ok = report(stopped);
}
console.log(`${ok ? "ok   " : "ERROR"} test:integration (${seconds(Date.now() - started)})`);
process.exit(ok ? 0 : 1);
