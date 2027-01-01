import { createDecoder, readVarUint } from "lib0/decoding";
import { createEncoder, toUint8Array, writeVarUint, writeVarUint8Array } from "lib0/encoding";
import { expect } from "vitest";
import * as sync from "y-protocols/sync";
import * as Y from "yjs";

// The other side of a room, as the web does it. It runs in workerd and in Node.
export function listen(socket: WebSocket) {
  socket.binaryType = "arraybuffer";
  const received: (Uint8Array | string)[] = [];
  const closed = new Promise<number>((resolve) => socket.addEventListener("close", (e) => resolve(e.code)));
  socket.addEventListener("message", (e: MessageEvent) => {
    received.push(typeof e.data === "string" ? e.data : new Uint8Array(e.data as ArrayBuffer));
  });
  // The numbers after the type, for the messages that only carry numbers.
  const numbers = (type: number) =>
    received.flatMap((message) => {
      if (typeof message === "string" || message[0] !== type) return [];
      const decoder = createDecoder(message);
      readVarUint(decoder);
      const found = [];
      while (decoder.pos < message.byteLength) found.push(readVarUint(decoder));
      return [found];
    });
  return { socket, received, closed, numbers };
}

export const updateOf = (update: Uint8Array, step: number = sync.messageYjsUpdate) => {
  const encoder = createEncoder();
  writeVarUint(encoder, 0);
  writeVarUint(encoder, step);
  writeVarUint8Array(encoder, update);
  return toUint8Array(encoder);
};

// A Yjs document kept equal to the one of the room with y-protocols.
export function synchronize(connection: ReturnType<typeof listen>, doc = new Y.Doc()) {
  const { socket } = connection;
  let sent = 0;
  const answer = (message: Uint8Array) => {
    const decoder = createDecoder(message);
    if (readVarUint(decoder) !== 0) return;
    const encoder = createEncoder();
    writeVarUint(encoder, 0);
    sync.readSyncMessage(decoder, encoder, doc, socket);
    const bytes = toUint8Array(encoder);
    if (bytes.byteLength <= 1) return;
    sent += 1;
    socket.send(bytes);
  };
  for (const message of connection.received) if (typeof message !== "string") answer(message);
  socket.addEventListener("message", (e: MessageEvent) => {
    if (typeof e.data !== "string") answer(new Uint8Array(e.data as ArrayBuffer));
  });
  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin === socket || socket.readyState !== WebSocket.OPEN) return;
    sent += 1;
    socket.send(updateOf(update));
  });
  const encoder = createEncoder();
  writeVarUint(encoder, 0);
  sync.writeSyncStep1(encoder, doc);
  socket.send(toUint8Array(encoder));
  const safe = () => connection.numbers(100).at(-1)?.[0] ?? 0;
  return {
    ...connection,
    doc,
    elements: doc.getMap<string>("elements"),
    safe,
    // Until the room says that everything sent is safe.
    saved: () => expect.poll(() => sent > 0 && safe() === sent, { timeout: 10_000 }).toBe(true),
  };
}

export const contentOf = (doc: Y.Doc) => doc.getMap("elements").toJSON();
export const decoded = (content: Uint8Array) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, content);
  return contentOf(doc);
};
// The content of a diagram with these elements.
export const documentWith = (elements: Record<string, string>) => {
  const doc = new Y.Doc();
  for (const [key, value] of Object.entries(elements)) doc.getMap("elements").set(key, value);
  return new Uint8Array(Y.encodeStateAsUpdate(doc));
};
