// Limits of a room. A connection that goes over one is closed with a code of ours, which the web can tell apart.
export const MAX_MESSAGE_BYTES = 1024 * 1024;
export const MAX_CONNECTIONS = 50;

export const CLOSE = {
  unsupportedData: { code: 1003, reason: "binary_only", when: "it sent text" },
  messageTooBig: {
    code: 4001,
    reason: "message_too_big",
    when: `it sent more than ${MAX_MESSAGE_BYTES} bytes at once`,
  },
  roomFull: { code: 4002, reason: "room_full", when: `the room already has ${MAX_CONNECTIONS} connections` },
} as const;
