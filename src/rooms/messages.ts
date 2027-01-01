import { createDecoder, hasContent, readVarString, readVarUint, readVarUint8Array } from "lib0/decoding";
import { createEncoder, toUint8Array, writeVarUint, writeVarUint8Array } from "lib0/encoding";

// What travels through a room, in docs/room-protocol.md. The first ones are those of y-websocket, so that its clients
// understand them; ours start at 100, far from any it may add.
const SYNC = 0;
const AWARENESS = 1;
const QUERY_AWARENESS = 3;
const STORED = 100;
const SAVING = 101;
const SIZE = 102;
const STEP_1 = 0;
const STEP_2 = 1;
const UPDATE = 2;

export type Message =
  | { kind: "step1"; stateVector: Uint8Array }
  | { kind: "change"; update: Uint8Array }
  | { kind: "awareness" }
  | { kind: "query_awareness" };

// undefined for whatever is not exactly one message of the protocol.
export function readMessage(bytes: Uint8Array): Message | undefined {
  try {
    const decoder = createDecoder(bytes);
    const message = read(decoder);
    return hasContent(decoder) ? undefined : message;
  } catch {
    return undefined;
  }
}

function read(decoder: ReturnType<typeof createDecoder>): Message | undefined {
  switch (readVarUint(decoder)) {
    case SYNC: {
      const step = readVarUint(decoder);
      if (step === STEP_1) return { kind: "step1", stateVector: readVarUint8Array(decoder) };
      if (step === STEP_2 || step === UPDATE) return { kind: "change", update: readVarUint8Array(decoder) };
      return undefined;
    }
    case AWARENESS:
      return isAwareness(readVarUint8Array(decoder)) ? { kind: "awareness" } : undefined;
    case QUERY_AWARENESS:
      return { kind: "query_awareness" };
    default:
      return undefined;
  }
}

// It is passed on as it came, so what would break the others has to be stopped here.
function isAwareness(bytes: Uint8Array): boolean {
  const decoder = createDecoder(bytes);
  for (let left = readVarUint(decoder); left > 0; left -= 1) {
    readVarUint(decoder); // client
    readVarUint(decoder); // clock
    JSON.parse(readVarString(decoder));
  }
  return !hasContent(decoder);
}

const message = (...numbers: number[]) => {
  const encoder = createEncoder();
  for (const number of numbers) writeVarUint(encoder, number);
  return encoder;
};
const withBytes = (bytes: Uint8Array, ...numbers: number[]) => {
  const encoder = message(...numbers);
  writeVarUint8Array(encoder, bytes);
  return toUint8Array(encoder);
};

export const step1Message = (stateVector: Uint8Array) => withBytes(stateVector, SYNC, STEP_1);
export const step2Message = (update: Uint8Array) => withBytes(update, SYNC, STEP_2);
export const updateMessage = (update: Uint8Array) => withBytes(update, SYNC, UPDATE);
export const queryAwarenessMessage = () => toUint8Array(message(QUERY_AWARENESS));
export const storedMessage = (changes: number) => toUint8Array(message(STORED, changes));
export const sizeMessage = (bytes: number, most: number) => toUint8Array(message(SIZE, bytes, most));
// Whether what is safe in the room is getting to the database.
export const DATABASE = { answers: 0, doesNotAnswer: 1, refuses: 2 } as const;
export const savingMessage = (database: (typeof DATABASE)[keyof typeof DATABASE]) =>
  toUint8Array(message(SAVING, database));
