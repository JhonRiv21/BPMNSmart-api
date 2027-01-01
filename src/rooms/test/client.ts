import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect } from "vitest";
import type * as Y from "yjs";
import type { Env } from "../../platform/config/env.ts";
import { PROTOCOL } from "../limits.ts";
import type { Pass } from "../ports.ts";
import { createTickets } from "../ticket.ts";
import { listen, synchronize } from "./yjs-client.ts";

export const ONE = "7d9f3c1e-0b52-4c1a-9a57-3f0c2f4b1a01";
export const OTHER = "7d9f3c1e-0b52-4c1a-9a57-3f0c2f4b1a02";
export const ANA = "7d9f3c1e-0b52-4c1a-9a57-3f0c2f4b1a0a";
export const bindings = env as unknown as Env;
export const rooms = bindings.ROOMS;
const worker = (exports as unknown as { default: Fetcher }).default;
export const tickets = createTickets([bindings.ROOM_TICKET_SECRET]);

export const ticketFor = (diagramId: string, pass: Partial<Pass> = {}) =>
  tickets.issue({ userId: ANA, ownerId: ANA, permission: "edit", diagramId, ...pass });
export const ask = (id: string, headers: Record<string, string> = {}) =>
  worker.fetch(`http://api.test/rooms/${id}`, { headers });
export const askWith = (id: string, ticket: string, headers: Record<string, string> = {}) =>
  ask(id, { upgrade: "websocket", "sec-websocket-protocol": `${PROTOCOL}, ticket.${ticket}`, ...headers });

// There is no Postgres here: the room is told beforehand which diagram it is, as if it had already brought it.
export const prepare = (diagramId: string, content?: Uint8Array) =>
  runInDurableObject(rooms.getByName(diagramId), (_room, { storage }) => {
    if (storage.kv.get("diagram")) return;
    storage.kv.put("diagram", { diagramId, ownerId: ANA });
    if (content) storage.kv.put("whole", content);
  });

// A connection as it comes, without a document behind.
export async function connect(id: string, options: { pass?: Partial<Pass>; headers?: Record<string, string> } = {}) {
  await prepare(id.toLowerCase());
  const response = await askWith(id, await ticketFor(id.toLowerCase(), options.pass), options.headers);
  expect(response.status).toBe(101);
  const { webSocket } = response;
  if (!webSocket) throw new Error("the answer brought no socket");
  const connection = listen(webSocket);
  webSocket.accept();
  return { ...connection, response, say: (...bytes: number[]) => webSocket.send(new Uint8Array(bytes)) };
}

export const open = async (id: string, doc?: Y.Doc, options?: Parameters<typeof connect>[1]) => {
  const connection = await connect(id, options);
  return { ...connection, ...synchronize(connection, doc) };
};
