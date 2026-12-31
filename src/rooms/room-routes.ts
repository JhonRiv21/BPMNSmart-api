import { createRoute, z } from "@hono/zod-openapi";
import { createRouter } from "../platform/http/app.ts";
import { CLOSE } from "./limits.ts";
import { commonResponses, errorResponse, type ErrorBody } from "../platform/http/errors.ts";

// Hands the upgrade request to the room of that diagram.
export type EnterRoom = (diagramId: string, request: Request) => Promise<Response>;

// Lower case always: the name of the room is compared letter by letter, and one diagram must not get two rooms.
const DiagramId = z.uuid().toLowerCase();

const enterRoom = createRoute({
  method: "get",
  path: "/rooms/{diagramId}",
  summary: "Real-time room of a diagram (WebSocket, binary messages only)",
  description: [
    "Each binary message reaches the other connections of the room. The API closes a connection with:",
    ...Object.values(CLOSE).map(({ code, reason, when }) => `- ${code} \`${reason}\`: ${when}`),
    "",
    "Above 32 MiB the platform closes it on its own with 1009, before the room sees the message.",
  ].join("\n"),
  request: { params: z.object({ diagramId: DiagramId }) },
  responses: {
    ...commonResponses(),
    101: { description: "Connected to the room" },
    400: errorResponse("The id of the diagram is not a UUID"),
    403: errorResponse("The page that connects is not an allowed origin"),
    426: errorResponse("The request does not ask for a WebSocket"),
  },
});

export const roomRoutes = ({ webOrigins, enter }: { webOrigins: string[]; enter: EnterRoom }) =>
  createRouter().openapi(enterRoom, async (c) => {
    if (c.req.header("upgrade")?.toLowerCase() !== "websocket")
      return c.json({ error: "upgrade_required" } satisfies ErrorBody, 426);
    // The browser does not apply CORS to a WebSocket: without this, any page could connect.
    const origin = c.req.header("origin");
    if (origin !== undefined && !webOrigins.includes(origin))
      return c.json({ error: "origin_not_allowed" } satisfies ErrorBody, 403);
    return enter(c.req.valid("param").diagramId, c.req.raw);
  });
