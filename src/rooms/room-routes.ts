import { createRoute, z } from "@hono/zod-openapi";
import { createRouter } from "../platform/http/app.ts";
import {
  commonResponses,
  errorResponse,
  privateResponses,
  privateRoute,
  type ErrorBody,
} from "../platform/http/errors.ts";
import { userOf } from "../platform/http/session.ts";
import type { Logger } from "../platform/logger/logger.ts";
import { CLOSE, PROTOCOL } from "./limits.ts";
import type { MayOpen, Rooms } from "./ports.ts";
import { TICKET_SECONDS, type Tickets } from "./ticket.ts";

const TICKET_PREFIX = "ticket.";

// Lower case always: the name of the room is compared letter by letter, and one diagram must not get two rooms.
const params = z.object({ diagramId: z.uuid().toLowerCase() });
const badId = errorResponse("The id of the diagram is not a UUID");

const giveTicket = createRoute({
  ...privateRoute,
  method: "post",
  path: "/diagrams/{diagramId}/room-ticket",
  summary: "A ticket to enter the room of a diagram",
  description: `It opens that room, once, within ${TICKET_SECONDS} seconds. Ask for one before each connection.`,
  request: { params },
  responses: {
    ...privateResponses(),
    201: {
      description: "The ticket. It goes in the second subprotocol of the connection",
      content: { "application/json": { schema: z.object({ ticket: z.string() }).openapi("RoomTicket") } },
    },
    400: badId,
    404: errorResponse("There is no such diagram, or it belongs to someone else: the answer is the same"),
  },
});

const enterRoom = createRoute({
  method: "get",
  path: "/rooms/{diagramId}",
  summary: "Real-time room of a diagram (WebSocket)",
  description: [
    `It is opened with two subprotocols: \`${PROTOCOL}\` and \`${TICKET_PREFIX}<ticket>\`, with a ticket of \`POST /diagrams/{diagramId}/room-ticket\`. The messages are in \`docs/room-protocol.md\`. The API closes a connection with:`,
    ...Object.values(CLOSE).map(({ code, reason, when }) => `- ${code} \`${reason}\`: ${when}`),
    "",
    "Above 32 MiB the platform closes it on its own with 1009, before the room sees the message.",
  ].join("\n"),
  request: { params },
  responses: {
    ...commonResponses(),
    101: { description: "Connected to the room" },
    400: badId,
    401: errorResponse("The ticket is missing, expired, used, altered or of another diagram. It never says which"),
    403: errorResponse("The page that connects is not an allowed origin"),
    404: errorResponse("The diagram was deleted after the ticket was given"),
    426: errorResponse("The request does not ask for a WebSocket"),
    503: errorResponse("The room cannot bring the content yet. Worth trying again, with another ticket"),
  },
});

export interface RoomRoutes {
  webOrigins: string[];
  rooms: Rooms;
  tickets: Tickets;
  mayOpen: MayOpen;
  logger: Logger;
}

export const roomRoutes = ({ webOrigins, rooms, tickets, mayOpen, logger }: RoomRoutes) =>
  createRouter()
    .openapi(giveTicket, async (c) => {
      const [userId, { diagramId }] = [userOf(c), c.req.valid("param")];
      const access = await mayOpen(userId, diagramId);
      if (!access) return c.json({ error: "not_found" } satisfies ErrorBody, 404);
      return c.json({ ticket: await tickets.issue({ userId, diagramId, ...access }) }, 201);
    })
    .openapi(enterRoom, async (c) => {
      if (c.req.header("upgrade")?.toLowerCase() !== "websocket")
        return c.json({ error: "upgrade_required" } satisfies ErrorBody, 426);
      // The browser does not apply CORS to a WebSocket: without this, any page could connect.
      const origin = c.req.header("origin");
      if (origin !== undefined && !webOrigins.includes(origin))
        return c.json({ error: "origin_not_allowed" } satisfies ErrorBody, 403);

      const { diagramId } = c.req.valid("param");
      const offered = (c.req.header("sec-websocket-protocol") ?? "").split(",").map((name) => name.trim());
      const ticket = offered.find((name) => name.startsWith(TICKET_PREFIX))?.slice(TICKET_PREFIX.length);
      const checked =
        ticket !== undefined && offered.includes(PROTOCOL)
          ? await tickets.verify(ticket, diagramId)
          : { cause: "no_ticket" };
      if ("cause" in checked) {
        logger.info("ticket_rejected", { diagramId, cause: checked.cause });
        return c.json({ error: "unauthorized" } satisfies ErrorBody, 401);
      }
      return rooms.enter(checked.pass);
    });
