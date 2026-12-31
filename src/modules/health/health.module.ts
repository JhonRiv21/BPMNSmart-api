import type { Database } from "../../platform/db/database.ts";
import { describeError, type Logger } from "../../platform/logger/logger.ts";
import { checkHealth } from "./application/check-health.ts";
import { healthRoutes } from "./http/health-routes.ts";
import { createPostgresProbe } from "./infrastructure/postgres-probe.ts";

export function createHealthModule({ database, logger }: { database: Database; logger: Logger }) {
  const probe = createPostgresProbe(database);
  return {
    routes: healthRoutes(() =>
      checkHealth(probe, (error) => logger.error("database_unavailable", describeError(error))),
    ),
    // Rejects when the query fails, so the platform records the run as failed.
    async keepDatabaseActive() {
      try {
        await probe.keepAlive();
        logger.info("database_kept_active");
      } catch (error) {
        logger.error("keep_alive_failed", describeError(error));
        throw error;
      }
    },
  };
}
