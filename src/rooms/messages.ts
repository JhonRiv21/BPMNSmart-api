import { createDecoder, hasContent, readVarString, readVarUint, readVarUint8Array } from "lib0/decoding";
import { createEncoder, toUint8Array, writeVarUint, writeVarUint8Array } from "lib0/encoding";
import { MESSAGES, SYNC_STEPS, type DATABASE } from "./protocol.ts";

// What travels through a room, with the numbers of protocol.ts.
const [SYNC, AWARENESS, QUERY_AWARENESS] = [MESSAGES.sync.type, MESSAGES.awareness.type, MESSAGES.queryAwareness.type];
const { step1: STEP_1, step2: STEP_2, update: UPDATE } = SYNC_STEPS;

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
export const storedMessage = (changes: number) => toUint8Array(message(MESSAGES.stored.type, changes));
export const sizeMessage = (bytes: number, most: number) => toUint8Array(message(MESSAGES.size.type, bytes, most));
export const savingMessage = (database: (typeof DATABASE)[keyof typeof DATABASE]) =>
  toUint8Array(message(MESSAGES.saving.type, database));
