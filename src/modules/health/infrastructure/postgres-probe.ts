import type { Database } from "../../../platform/db/database.ts";
import type { DatabaseProbe } from "../ports/database-probe.ts";

// Two different queries on purpose: the statistics of Postgres group them by structure, not by text, and the daily one
// has to be told apart from the health checks.
export const createPostgresProbe = (database: Database): DatabaseProbe => ({
  async ping() {
    await database.use((sql) => sql`select 1 as ping`);
  },
  async keepAlive() {
    await database.use((sql) => sql`select now() as keep_alive`);
  },
});
