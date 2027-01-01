// What it costs a room to wake up with a document of each size, which is what the platform probe cannot tell from a
// request: the work happens when a message arrives at an object that was asleep.
import { randomUUID } from "node:crypto";
import { createDecoder, readVarUint } from "lib0/decoding";
import { createEncoder, toUint8Array, writeVarUint, writeVarUint8Array } from "lib0/encoding";
import * as Y from "yjs";
import { median } from "./platform.mjs";

export const ROOM_SIZES = [50, 500, 2000];
// A change goes to the database 20 seconds later, which wakes the room, and it takes 10 more to fall asleep.
const SILENCE_MS = 36_000;
const ROUNDS = 5;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Of things like the ones of a diagram: many small objects cost far more than one long text of the same weight.
export function documentOf(kilobytes) {
  const doc = new Y.Doc();
  const elements = doc.getMap("elements");
  for (let i = 0; Y.encodeStateAsUpdate(doc).byteLength < kilobytes * 1024;)
    doc.transact(() => {
      for (let more = 0; more < 50; more += 1, i += 1) {
        const element = new Y.Map();
        elements.set(`element-${i}-${randomUUID()}`, element);
        for (const [key, value] of Object.entries({ type: "task", x: i, y: i * 2, w: 100, h: 80, name: `Task ${i}` }))
          element.set(key, value);
      }
    });
  return doc;
}

const changeMessage = (update) => {
  const encoder = createEncoder();
  writeVarUint(encoder, 0);
  writeVarUint(encoder, 2);
  writeVarUint8Array(encoder, update);
  return toUint8Array(encoder);
};
const WHOLE = new Uint8Array([0, 0, 1, 0]); // "I have nothing": the room answers with the whole document

// connect(room) → a WebSocket that is open. What happens there is told by the log, except whether it went well.
async function visit(connect, kilobytes) {
  const room = `00000000-0000-4000-8000-${String(kilobytes).padStart(12, "0")}`;
  const socket = await connect(room);
  socket.binaryType = "arraybuffer";
  let [safe, sent, closed] = [0, 0, undefined];
  socket.addEventListener("close", ({ code }) => (closed = code));
  socket.addEventListener("message", ({ data }) => {
    const decoder = createDecoder(new Uint8Array(data));
    if (readVarUint(decoder) === 100) safe = readVarUint(decoder);
  });
  const send = async (update) => {
    socket.send(changeMessage(update));
    sent += 1;
    for (let wait = 0; wait < 150 && safe < sent && closed === undefined; wait += 1) await pause(100);
  };
  const doc = documentOf(kilobytes);
  await send(Y.encodeStateAsUpdate(doc));
  const first = doc.getMap("elements").values().next().value;
  const change = async (x) => {
    const before = Y.encodeStateVector(doc);
    first.set("x", x);
    await send(Y.encodeStateAsUpdate(doc, before));
  };
  for (let round = 1; round <= ROUNDS && closed === undefined; round += 1) {
    await pause(SILENCE_MS);
    await change(round); // asleep
    await change(round + 0.5); // awake
    socket.send(WHOLE);
    await pause(500);
  }
  socket.close();
  return `${kilobytes} KB: ${safe} of ${sent} changes confirmed${closed === undefined ? "" : `, closed with ${closed}`}`;
}

// Locally, whoever never said anything sees the close of a room that can sleep some 10 seconds late.
async function closeOfTheSilent(connect) {
  const room = "00000000-0000-4000-8000-000000000001";
  const [silent, other] = [await connect(room), await connect(room)];
  const started = Date.now();
  const closed = new Promise((resolve) => silent.addEventListener("close", resolve));
  other.send("close");
  const isClosed = await Promise.race([closed.then(() => true), pause(60_000).then(() => false)]);
  return `whoever never sent anything saw the close ${isClosed ? `in ${Date.now() - started} ms` : "after more than a minute, or never"}`;
}

export const visitRooms = (connect) =>
  Promise.all([...ROOM_SIZES.map((kilobytes) => visit(connect, kilobytes)), closeOfTheSilent(connect)]);

const KINDS = {
  "whole awake": "The whole document arrives",
  "change asleep": "A small change, and the room was asleep",
  "change awake": "A small change, and it was awake",
  "asked awake": "Someone asks for the whole document",
  "alarm asleep": "Time to save, and it was asleep",
  "alarm awake": "Time to save, and it was awake",
};
// From the events of the log. The probe's room writes a line in each one: "probe <room> <kind> <asleep|awake>".
export function roomTable(events) {
  const lines = events.flatMap(({ logs, cpuTime, outcome }) => {
    const line = (logs ?? []).flatMap(({ message }) => message).find((text) => /^probe /.test(String(text)));
    const [, room, kind, state] = String(line ?? "").split(" ");
    return kind && typeof cpuTime === "number"
      ? [{ size: Number(room.slice(-12)), what: `${kind} ${state}`, cpuTime, outcome }]
      : [];
  });
  const rows = ROOM_SIZES.flatMap((size) =>
    Object.entries(KINDS).flatMap(([what, text]) => {
      const own = lines.filter((line) => line.size === size && line.what === what);
      if (own.length === 0) return [];
      const cpu = own.map((line) => line.cpuTime);
      const bad = [...new Set(own.map((line) => line.outcome).filter((outcome) => outcome !== "ok"))];
      return [
        `| ${size} KB | ${text} | ${own.length} | ${median(cpu)} / ${Math.max(...cpu)} | ${bad.join(", ") || "—"} |`,
      ];
    }),
  );
  return ["| Document | What | Times | CPU, ms: median / worst | Cut off |", "|---|---|---|---|---|", ...rows].join(
    "\n",
  );
}
