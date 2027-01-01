import {
  CLOSE,
  MAX_AWARENESS_BYTES,
  MAX_CONNECTIONS,
  MAX_DOCUMENT_BYTES,
  MAX_MESSAGE_BYTES,
  MAX_STAY_MS,
  PING,
  PING_EVERY_MS,
  PONG,
  PROTOCOL,
  TICKET_PREFIX,
} from "./limits.ts";

// The numbers a client and a room have to agree on. The room writes and reads its messages with these, and
// docs/room-protocol.json is made from them, so what the web copies is what the room does. In words, it is in
// docs/room-protocol.md.

// The first ones are those of y-websocket, so that its clients understand them; ours start at 100, far from any it may
// add.
export const MESSAGES = {
  sync: { type: 0, from: "both", content: "a step of y-protocols/sync: a varUint, then a varUint8Array" },
  awareness: { type: 1, from: "both", content: "a varUint8Array: an update of y-protocols/awareness" },
  queryAwareness: { type: 3, from: "both", content: "nothing" },
  stored: { type: 100, from: "room", content: "varUints", fields: ["changes"] },
  saving: { type: 101, from: "room", content: "varUints", fields: ["database"] },
  size: { type: 102, from: "room", content: "varUints", fields: ["bytes", "most"] },
} as const;
export const SYNC_STEPS = { step1: 0, step2: 1, update: 2 } as const;

// Whether what is safe in the room is getting to the database: what `saving` carries.
export const DATABASE = { answers: 0, doesNotAnswer: 1, refuses: 2 } as const;

export const roomProtocol = () => ({
  subprotocol: PROTOCOL,
  ticketPrefix: TICKET_PREFIX,
  messages: MESSAGES,
  syncSteps: SYNC_STEPS,
  database: DATABASE,
  ping: { text: PING, answer: PONG, everyMs: PING_EVERY_MS },
  close: Object.fromEntries(
    Object.values(CLOSE).map(({ code, reason, comeBack, when }) => [reason, { code, comeBack, when }]),
  ),
  limits: {
    messageBytes: MAX_MESSAGE_BYTES,
    awarenessBytes: MAX_AWARENESS_BYTES,
    documentBytes: MAX_DOCUMENT_BYTES,
    connections: MAX_CONNECTIONS,
    stayMs: MAX_STAY_MS,
  },
});
