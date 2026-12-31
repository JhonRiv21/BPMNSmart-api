import { execFileSync, spawnSync } from "node:child_process";
import postgres from "postgres";
import { createTestHarness } from "wrangler";

const required = (name: "TEST_DATABASE_URL" | "TEST_DATABASE_CONTAINER") => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing: run npm run test:integration`);
  return value;
};

export const databaseUrl = required("TEST_DATABASE_URL");
const container = required("TEST_DATABASE_CONTAINER");
export const WEB = "http://127.0.0.1:4910";

// The Worker as it is deployed: bundled from wrangler.jsonc and served by workerd over a real port.
export async function startWorker({ DATABASE_URL = databaseUrl, ...variables }: Record<string, string> = {}) {
  const server = createTestHarness({
    workers: [
      {
        configPath: "./wrangler.jsonc",
        secrets: { DATABASE_URL },
        vars: { WEB_ORIGINS: `${WEB},http://127.0.0.1:4911`, PREPARED_STATEMENTS: "true", ...variables },
      },
    ],
  });
  const { url } = await server.listen();
  return { server, url };
}

export const query = async <Row extends object>(text: string): Promise<Row[]> => {
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    return await sql.unsafe<Row[]>(text);
  } finally {
    await sql.end();
  }
};

const docker = (...args: string[]) => execFileSync("docker", args, { stdio: "pipe" });

export const database = {
  // Only the administrator of the container may change it, and `postgres` is not one.
  logStatements(on: boolean) {
    const admin = ["exec", container, "psql", "-U", "supabase_admin", "-h", "/var/run/postgresql", "-d", "postgres"];
    docker(
      ...admin,
      "-c",
      `alter system set log_statement = '${on ? "all" : "none"}'`,
      "-c",
      "select pg_reload_conf()",
    );
  },
  now: () =>
    execFileSync("docker", ["exec", container, "date", "-u", "+%Y-%m-%dT%H:%M:%SZ"], { encoding: "utf8" }).trim(),
  logsSince(moment: string) {
    const { stdout, stderr } = spawnSync("docker", ["logs", "--since", moment, container], { encoding: "utf8" });
    return `${stdout}\n${stderr}`;
  },
  stop: () => docker("stop", "-t", "2", container),
  freeze: () => docker("pause", container),
  unfreeze: () => docker("unpause", container),
  async start() {
    docker("start", container);
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        await query("select 1");
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    throw new Error("the database did not come back");
  },
};
