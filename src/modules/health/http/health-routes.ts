import { createRoute, z } from "@hono/zod-openapi";
import { createRouter } from "../../../platform/http/app.ts";
import { commonResponses } from "../../../platform/http/errors.ts";
import type { Health } from "../application/check-health.ts";

const Ok = z.object({ status: z.literal("ok") }).openapi("HealthOk");
const Unavailable = z
  .object({ status: z.literal("unavailable"), component: z.literal("database") })
  .openapi("HealthUnavailable");

const getHealth = createRoute({
  method: "get",
  path: "/health",
  summary: "Whether the API can work: it runs a real query on the database",
  responses: {
    ...commonResponses(),
    200: { description: "The database answered", content: { "application/json": { schema: Ok } } },
    503: { description: "A component does not answer", content: { "application/json": { schema: Unavailable } } },
  },
});

export const healthRoutes = (check: () => Promise<Health>) =>
  createRouter().openapi(getHealth, async (c) => {
    c.header("Cache-Control", "no-store");
    const health = await check();
    return health.status === "ok" ? c.json(health, 200) : c.json(health, 503);
  });
