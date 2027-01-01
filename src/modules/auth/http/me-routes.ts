import { createRoute, z } from "@hono/zod-openapi";
import { createRouter } from "../../../platform/http/app.ts";
import { privateResponses, privateRoute } from "../../../platform/http/errors.ts";
import { userOf } from "../../../platform/http/session.ts";

const getMe = createRoute({
  ...privateRoute,
  method: "get",
  path: "/me",
  summary: "Who the session belongs to",
  responses: {
    ...privateResponses(),
    200: {
      description: "The id of the person, and nothing else about them",
      content: { "application/json": { schema: z.object({ id: z.uuid() }).openapi("Me") } },
    },
  },
});

export const meRoutes = () => createRouter().openapi(getMe, (c) => c.json({ id: userOf(c) }, 200));
