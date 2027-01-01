import { createRoute, z } from "@hono/zod-openapi";
import { createRouter, jsonBody } from "../../../platform/http/app.ts";
import { errorResponse, privateResponses, privateRoute, type ErrorBody } from "../../../platform/http/errors.ts";
import { readBytes } from "../../../platform/http/read-bytes.ts";
import { userOf } from "../../../platform/http/session.ts";
import { UnavailableError } from "../../../platform/unavailable.ts";
import { createDiagram } from "../application/create-diagram.ts";
import {
  DEFAULT_TITLE,
  isOneLine,
  isTitle,
  normalizeTitle,
  MAX_CONTENT_BYTES,
  MAX_DIAGRAMS_PER_USER,
  MAX_TITLE_LENGTH,
  type Diagram,
} from "../domain/diagram.ts";
import type { LiveContent } from "../ports/diagram-contents.ts";
import type { DiagramRepository } from "../ports/diagram-repository.ts";

const BINARY = "application/octet-stream";

const DiagramId = z.uuid().toLowerCase();
// In words and not as maxLength or pattern: those would count what is sent, and the API counts what it keeps.
const TITLE_RULES = `The spaces around it are removed and it is normalized to NFC, and what is left is what counts: from 1 to ${MAX_TITLE_LENGTH} code points, with something visible among them. It takes no control characters, no line or paragraph separators (U+2028, U+2029) and none of the characters that reverse or isolate the direction of the text (U+202A to U+202E, U+2066 to U+2069).`;
const Title = z.string().refine(isOneLine).transform(normalizeTitle).refine(isTitle).openapi({
  type: "string",
  description: TITLE_RULES,
  minLength: 1,
  example: "Purchase",
});
const DiagramBody = z
  .object({ id: z.uuid(), title: z.string(), createdAt: z.iso.datetime(), updatedAt: z.iso.datetime() })
  .openapi("Diagram");

const one = (description: string) => ({ description, content: { "application/json": { schema: DiagramBody } } });
const params = z.object({ diagramId: DiagramId });
const missing = errorResponse("There is no such diagram, or it belongs to someone else: the answer is the same");
const badId = errorResponse("The id of the diagram is not a UUID");
const badMediaType = (type: string) => errorResponse(`The body is not ${type}`);
const binary = { [BINARY]: { schema: { type: "string" as const, format: "binary" } } };

const create = createRoute({
  ...privateRoute,
  method: "post",
  path: "/diagrams",
  summary: "Create a diagram, still without content",
  description: "Sending it again with the same `id` answers the diagram that is already there, unchanged.",
  middleware: jsonBody,
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            id: DiagramId.optional().openapi({ description: "Chosen by the client, so that it can safely try again" }),
            title: Title.optional().openapi({ description: `${TITLE_RULES} "${DEFAULT_TITLE}" when it is not given.` }),
          }),
        },
      },
    },
  },
  responses: {
    ...privateResponses(),
    200: one("It already existed with that id"),
    201: one("Created"),
    400: errorResponse("The id or the title is not valid, or the body is not JSON in UTF-8"),
    404: errorResponse("That id belongs to someone else's diagram"),
    409: {
      ...errorResponse(`\`diagram_limit_reached\`: the person already has ${MAX_DIAGRAMS_PER_USER} diagrams`),
    },
    413: errorResponse("The body is far larger than any title"),
    415: badMediaType("application/json"),
  },
});

const list = createRoute({
  ...privateRoute,
  method: "get",
  path: "/diagrams",
  summary: "The diagrams of the person, the last changed first",
  description: `All of them, ${MAX_DIAGRAMS_PER_USER} at most: there are no pages.`,
  responses: {
    ...privateResponses(),
    200: {
      description: "The list, empty when there are none",
      content: { "application/json": { schema: z.object({ diagrams: z.array(DiagramBody) }).openapi("DiagramList") } },
    },
  },
});

const get = createRoute({
  ...privateRoute,
  method: "get",
  path: "/diagrams/{diagramId}",
  summary: "One diagram, without its content",
  request: { params },
  responses: { ...privateResponses(), 200: one("The diagram"), 400: badId, 404: missing },
});

const rename = createRoute({
  ...privateRoute,
  method: "patch",
  path: "/diagrams/{diagramId}",
  summary: "Change the title",
  middleware: jsonBody,
  request: {
    params,
    body: { required: true, content: { "application/json": { schema: z.object({ title: Title }) } } },
  },
  responses: {
    ...privateResponses(),
    200: one("The diagram with its new title"),
    400: errorResponse("The id or the title is not valid, or the body is not JSON in UTF-8"),
    404: missing,
    413: errorResponse("The body is far larger than any title"),
    415: badMediaType("application/json"),
  },
});

const remove = createRoute({
  ...privateRoute,
  method: "delete",
  path: "/diagrams/{diagramId}",
  summary: "Delete a diagram and its content, for good",
  description: "Whoever has it open is disconnected.",
  request: { params },
  responses: { ...privateResponses(), 204: { description: "Deleted" }, 400: badId, 404: missing },
});

const saveContent = createRoute({
  ...privateRoute,
  method: "put",
  path: "/diagrams/{diagramId}/content",
  summary: "Save the content, joined to what there is",
  description:
    "A Yjs update (version 1), such as the whole document. It is one more change: it reaches whoever has the diagram open, and nothing that was there is lost. For whoever saves without a connection to the room. After a 503 it may be in the room already, on its way to the database: sending it again is safe, because what is already there is not joined twice.",
  request: { params, body: { required: true, content: binary } },
  responses: {
    ...privateResponses(),
    200: one("Saved. `updatedAt` is the moment it was"),
    400: errorResponse("The id of the diagram is not a UUID, or the content is not a Yjs update"),
    404: missing,
    413: errorResponse(
      `\`content_too_large\`: more than ${MAX_CONTENT_BYTES} bytes, or the document would be. Nothing changes. A document that is already over the limit only takes what makes it smaller or only deletes`,
    ),
    415: badMediaType(BINARY),
    422: errorResponse(
      "`content_incomplete`: too much of it depends on changes that are not there; send the whole document. Nothing changes. `content_refused`: the room took it and the database does not. Insisting is of no use",
    ),
    429: {
      ...errorResponse("`too_many_requests`: this diagram was saved too many times within a minute. Nothing changes"),
      headers: z.object({ "Retry-After": z.string().openapi({ description: "Seconds to wait" }) }),
    },
  },
});

const readContent = createRoute({
  ...privateRoute,
  method: "get",
  path: "/diagrams/{diagramId}/content",
  summary: "The content as it is now",
  description: "The whole document as a Yjs update, with what its room has not passed on to the database yet.",
  request: { params },
  responses: {
    ...privateResponses(),
    200: { description: "The content", content: binary },
    204: { description: "Nothing has been saved yet" },
    400: badId,
    404: missing,
    409: errorResponse(
      "`content_unreadable`: what is saved is not a Yjs document. Saving a good one replaces it; until then it stays",
    ),
  },
});

const toBody = ({ id, title, createdAt, updatedAt }: Diagram) => ({
  id,
  title,
  createdAt: createdAt.toISOString(),
  updatedAt: updatedAt.toISOString(),
});
const NOT_FOUND = { error: "not_found" } satisfies ErrorBody;

// An error from inside a room comes out without its class: this gives it back the one that answers 503.
const unavailable = () => new UnavailableError("The room", "ROOM_UNAVAILABLE");

export const diagramRoutes = (diagrams: DiagramRepository, live: LiveContent) =>
  createRouter()
    .openapi(create, async (c) => {
      const result = await createDiagram(diagrams, userOf(c), c.req.valid("json"));
      switch (result.outcome) {
        case "created":
          return c.json(toBody(result.diagram), 201);
        case "existing":
          return c.json(toBody(result.diagram), 200);
        case "limit_reached":
          return c.json({ error: "diagram_limit_reached" } satisfies ErrorBody, 409);
        case "taken":
          return c.json(NOT_FOUND, 404);
      }
    })
    .openapi(list, async (c) => c.json({ diagrams: (await diagrams.list(userOf(c))).map(toBody) }, 200))
    .openapi(get, async (c) => {
      const diagram = await diagrams.find(userOf(c), c.req.valid("param").diagramId);
      return diagram ? c.json(toBody(diagram), 200) : c.json(NOT_FOUND, 404);
    })
    .openapi(rename, async (c) => {
      const { title } = c.req.valid("json");
      const diagram = await diagrams.rename(userOf(c), c.req.valid("param").diagramId, title);
      return diagram ? c.json(toBody(diagram), 200) : c.json(NOT_FOUND, 404);
    })
    .openapi(remove, async (c) => {
      const [ownerId, { diagramId }] = [userOf(c), c.req.valid("param")];
      if (!(await diagrams.find(ownerId, diagramId))) return c.json(NOT_FOUND, 404);
      switch ((await live.remove({ ownerId, diagramId })).outcome) {
        case "removed":
          return c.body(null, 204);
        case "no_diagram":
          return c.json(NOT_FOUND, 404);
        case "unavailable":
          throw unavailable();
      }
    })
    .openapi(saveContent, async (c) => {
      if (c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !== BINARY)
        return c.json({ error: "unsupported_media_type" } satisfies ErrorBody, 415);
      const bytes = await readBytes(c.req.raw, MAX_CONTENT_BYTES);
      if (!bytes) return c.json({ error: "content_too_large" } satisfies ErrorBody, 413);
      const [ownerId, { diagramId }] = [userOf(c), c.req.valid("param")];
      const diagram = await diagrams.find(ownerId, diagramId);
      if (!diagram) return c.json(NOT_FOUND, 404);
      const saved = await live.save({ ownerId, diagramId }, bytes);
      switch (saved.outcome) {
        case "saved":
          return c.json(toBody({ ...diagram, updatedAt: saved.updatedAt }), 200);
        case "too_large":
          return c.json({ error: "content_too_large" } satisfies ErrorBody, 413);
        case "invalid":
          return c.json({ error: "invalid_request" } satisfies ErrorBody, 400);
        case "incomplete":
          return c.json({ error: "content_incomplete" } satisfies ErrorBody, 422);
        case "refused":
          return c.json({ error: "content_refused" } satisfies ErrorBody, 422);
        case "too_often":
          return c.json({ error: "too_many_requests" } satisfies ErrorBody, 429, {
            "Retry-After": String(saved.seconds),
          });
        case "no_diagram":
          return c.json(NOT_FOUND, 404);
        case "unavailable":
          throw unavailable();
      }
    })
    .openapi(readContent, async (c) => {
      const [ownerId, { diagramId }] = [userOf(c), c.req.valid("param")];
      if (!(await diagrams.find(ownerId, diagramId))) return c.json(NOT_FOUND, 404);
      const saved = await live.read({ ownerId, diagramId });
      if (saved.outcome !== "read") {
        if (saved.outcome === "unavailable") throw unavailable();
        if (saved.outcome === "unreadable") return c.json({ error: "content_unreadable" } satisfies ErrorBody, 409);
        return c.json(NOT_FOUND, 404);
      }
      if (!saved.content) return c.body(null, 204);
      return c.body(new Uint8Array(saved.content), 200, {
        "Content-Type": BINARY,
        // Whatever someone saved, no browser may take it for a page.
        "X-Content-Type-Options": "nosniff",
      });
    });
