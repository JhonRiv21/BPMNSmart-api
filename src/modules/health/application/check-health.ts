import type { DatabaseProbe } from "../ports/database-probe.ts";

export type Health = { status: "ok" } | { status: "unavailable"; component: "database" };

export async function checkHealth(database: DatabaseProbe, onFailure: (error: unknown) => void): Promise<Health> {
  try {
    await database.ping();
    return { status: "ok" };
  } catch (error) {
    onFailure(error);
    return { status: "unavailable", component: "database" };
  }
}
