// Limits of a room. A connection that goes over one is closed with a code of ours, which the web can tell apart.
//
// The table of Postgres takes twice as much, and a value of the storage of the room, 8 MB: whatever the room takes fits.
export const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
export const MAX_STORED_BYTES = 2 * MAX_DOCUMENT_BYTES;
// Changes that arrived before another they depend on. A client that sends in order leaves none; one that draws while it
// synchronizes, a few small ones for an instant. Nobody can see them, so whatever waits for too long is forgotten: an
// hour, the longest stay, because whoever sent it has had to come back by then, and that sends it all again.
export const MAX_WAITING_BYTES = 64 * 1024;
export const MAX_WAITING_MS = 60 * 60_000;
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

// comeBack: whether the client should connect again on its own, with another ticket. "no": something has to change
// first. "later": after a minute. Any other code is the network or the platform, and is "now".
export const CLOSE = {
  unsupportedData: { code: 1003, reason: "binary_only", comeBack: "no", when: "it sent text" },
  messageTooBig: {
    code: 4001,
    reason: "message_too_big",
    comeBack: "no",
    when: `it sent more than ${MAX_MESSAGE_BYTES} bytes at once, or more than ${MAX_AWARENESS_BYTES} of awareness`,
  },
  roomFull: {
    code: 4002,
    reason: "room_full",
    comeBack: "later",
    when: `the room already has ${MAX_CONNECTIONS} connections`,
  },
  documentTooLarge: {
    code: 4003,
    reason: "document_too_large",
    comeBack: "no",
    when: `its change would take the document over ${MAX_DOCUMENT_BYTES} bytes, and was not taken. Coming back with that change in place ends the same way. Over the limit, only what makes it smaller or only deletes is taken`,
  },
  invalidMessage: {
    code: 4004,
    reason: "invalid_message",
    comeBack: "no",
    when: "it sent something that is not of the protocol",
  },
  diagramDeleted: {
    code: 4005,
    reason: "diagram_deleted",
    comeBack: "no",
    when: "the diagram no longer exists. Do not come back",
  },
  roomRestarted: {
    code: 4006,
    reason: "room_restarted",
    comeBack: "now",
    when: "the room lost changes it had not confirmed yet. Come back, and the synchronization sends them again",
  },
  readOnly: {
    code: 4007,
    reason: "read_only",
    comeBack: "no",
    when: "its ticket only lets it look, and it sent a change",
  },
  stayOver: {
    code: 4008,
    reason: "stay_over",
    comeBack: "now",
    when: `it has been in for ${MAX_STAY_MS / 60_000} minutes. Ask for another ticket`,
  },
  contentUnreadable: {
    code: 4009,
    reason: "content_unreadable",
    comeBack: "no",
    when: "what is saved is not a Yjs document, so there is nothing to draw. A `PUT` of a good one replaces it",
  },
  tooOften: {
    code: 4010,
    reason: "too_often",
    comeBack: "later",
    when: `more than ${MAX_ENTRIES_PER_MINUTE} connections came into the room within a minute. Wait before coming back`,
  },
  missingChanges: {
    code: 4011,
    reason: "missing_changes",
    comeBack: "now",
    when: `it sent more than ${MAX_WAITING_BYTES} bytes of changes that depend on others the room does not have. Come back, and the synchronization sends them all`,
  },
} as const;

// What a client sends to know that the connection is alive, and the answer. The runtime gives it without waking the room,
// which any other message would do. They are the only text there is.
export const PING = "ping";
export const PONG = "pong";

// What is recommended, while somebody is looking at the page.
export const PING_EVERY_MS = 30_000;

export const PROTOCOL = "bpmnsmart.v1";
export const TICKET_PREFIX = "ticket.";
export const PASS_HEADER = "x-pass";
