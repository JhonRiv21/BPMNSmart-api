// Limits of a room. A connection that goes over one is closed with a code of ours, which the web can tell apart.
//
// The table of Postgres takes twice as much, and a value of the storage of the room, 8 MB: whatever the room takes fits.
export const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
// A whole document fits in one message: it is how a large one arrives the first time, or after a while offline.
export const MAX_MESSAGE_BYTES = MAX_DOCUMENT_BYTES + 1024;
export const MAX_AWARENESS_BYTES = 16 * 1024;
export const MAX_CONNECTIONS = 50;
export const MAX_STAY_MS = 60 * 60_000;

// To the storage of the room: soon after a pause, and never twice within the spacing, except when the last one leaves. The free plan gives 100,000
// written rows a day to the whole account; the sums are in D31.
export const FIRST_WRITE_MS = 300;
export const WRITE_SPACING_MS = 2_000;
// What was written since the last whole copy is kept apart until it weighs this, and then it is all written again.
export const COMPACT_BYTES = 64 * 1024;
// What is not spaced, counted. Saving through the API takes three or four rows, and coming in, one (D31).
export const MAX_REQUESTS_PER_MINUTE = 12;
export const MAX_ENTRIES_PER_MINUTE = 60;

// To Postgres.
export const SAVE_EVERY_MS = 20_000;
export const RETRY_FIRST_MS = 5_000;
export const RETRY_MOST_MS = 5 * 60_000;

export const CLOSE = {
  unsupportedData: { code: 1003, reason: "binary_only", when: "it sent text" },
  messageTooBig: {
    code: 4001,
    reason: "message_too_big",
    when: `it sent more than ${MAX_MESSAGE_BYTES} bytes at once, or more than ${MAX_AWARENESS_BYTES} of awareness`,
  },
  roomFull: { code: 4002, reason: "room_full", when: `the room already has ${MAX_CONNECTIONS} connections` },
  documentTooLarge: {
    code: 4003,
    reason: "document_too_large",
    when: `its change would take the document over ${MAX_DOCUMENT_BYTES} bytes, and was not taken. Coming back with that change in place ends the same way. Over the limit, only what makes it smaller is taken`,
  },
  invalidMessage: { code: 4004, reason: "invalid_message", when: "it sent something that is not of the protocol" },
  diagramDeleted: { code: 4005, reason: "diagram_deleted", when: "the diagram no longer exists. Do not come back" },
  roomRestarted: {
    code: 4006,
    reason: "room_restarted",
    when: "the room lost changes it had not confirmed yet. Come back, and the synchronization sends them again",
  },
  readOnly: { code: 4007, reason: "read_only", when: "its ticket only lets it look, and it sent a change" },
  stayOver: {
    code: 4008,
    reason: "stay_over",
    when: `it has been in for ${MAX_STAY_MS / 60_000} minutes. Ask for another ticket`,
  },
  contentUnreadable: {
    code: 4009,
    reason: "content_unreadable",
    when: "what is saved is not a Yjs document, so there is nothing to draw. A `PUT` of a good one replaces it",
  },
  tooOften: {
    code: 4010,
    reason: "too_often",
    when: `more than ${MAX_ENTRIES_PER_MINUTE} connections came into the room within a minute. Wait before coming back`,
  },
} as const;

// What a client sends to know that the connection is alive, and the answer. The runtime gives it without waking the room,
// which any other message would do. They are the only text there is.
export const PING = "ping";
export const PONG = "pong";

export const PROTOCOL = "bpmnsmart.v1";
export const PASS_HEADER = "x-pass";
