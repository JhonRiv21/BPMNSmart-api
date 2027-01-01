import { evictDurableObject, reset, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { MAX_AWARENESS_BYTES, MAX_CONNECTIONS, MAX_DOCUMENT_BYTES, MAX_MESSAGE_BYTES, PROTOCOL } from "../limits.ts";
import type { Unsaved } from "../room-store.ts";
import { ANA, askWith, connect, ONE, open, OTHER, prepare, rooms, ticketFor } from "./client.ts";
import { contentOf, decoded, documentWith, updateOf } from "./yjs-client.ts";

const diagram = { diagramId: ONE, ownerId: ANA };
const room = () => rooms.getByName(ONE);
const live = async () => {
  const result = await room().read(diagram);
  return result.outcome === "read" && result.content ? decoded(result.content) : result;
};
const inRoom = <T>(look: (storage: DurableObjectStorage, state: DurableObjectState) => T | Promise<T>) =>
  runInDurableObject(room(), (_room, state) => look(state.storage, state));
const isOpen = ({ socket }: { socket: WebSocket }) => socket.readyState === WebSocket.OPEN;
// An awareness message of one client, as y-protocols writes it.
const awareness = (json: string) => {
  const text = new TextEncoder().encode(json);
  return [1, text.length + 4, 1, 7, 1, text.length, ...text];
};

afterEach(() => reset());

describe("the document of a room", () => {
  it("[H22-06] two connections that change it at once end up the same, and a third gets it whole", async () => {
    const [ana, ben] = [await open(ONE), await open(ONE)];
    ana.elements.set("task", "Ana");
    ben.elements.set("gateway", "Ben");
    const both = { task: "Ana", gateway: "Ben" };
    await expect.poll(() => [contentOf(ana.doc), contentOf(ben.doc)]).toEqual([both, both]);
    const eve = await open(ONE);
    await expect.poll(() => contentOf(eve.doc)).toEqual(both);
    expect(Y.encodeStateAsUpdate(eve.doc)).toEqual(Y.encodeStateAsUpdate(ana.doc));
    // Another diagram has nothing of this one.
    const flo = await open(OTHER);
    flo.elements.set("x", "Flo");
    await flo.saved();
    expect(contentOf(flo.doc)).toEqual({ x: "Flo" });
  });

  it.each(["hibernate", "close"] as const)(
    "[H22-07] what was confirmed is there when the object loses its memory (sockets: %s)",
    async (webSockets) => {
      const ana = await open(ONE);
      ana.elements.set("task", "first");
      await ana.saved();
      ana.elements.set("gateway", "second");
      await ana.saved();
      await evictDurableObject(room(), { webSockets });
      const ben = await open(ONE);
      await expect.poll(() => contentOf(ben.doc)).toEqual({ task: "first", gateway: "second" });
      // Not in Postgres yet, and the room knows it.
      expect(await inRoom((storage) => storage.kv.get<Unsaved>("unsaved"))).toBeDefined();
      if (webSockets === "close") return;
      // The connection that was there goes on as if nothing had happened.
      ana.elements.set("event", "third");
      await ana.saved();
      await expect.poll(() => ben.elements.get("event")).toBe("third");
    },
  );

  it("whoever had changes that were not confirmed when the memory was lost is sent to synchronize again", async () => {
    const [ana, ben] = [await open(ONE), await open(ONE)];
    await Promise.all([ana.saved(), ben.saved()]);
    // The tests cannot take the memory away with a write pending: they wait for it. This is what the seat would say.
    await inRoom((_storage, state) => {
      const [socket] = state.getWebSockets();
      const seat = socket?.deserializeAttachment() as { received: number };
      socket?.serializeAttachment({ ...seat, received: seat.received + 1 });
    });
    await evictDurableObject(room(), { webSockets: "hibernate" });
    await live();
    expect(await Promise.race([ana.closed, ben.closed])).toBe(4006);
    await expect.poll(() => [ana, ben].filter(isOpen)).toHaveLength(1);
  });

  it("says that a change is safe only once it is in the storage", async () => {
    const ana = await open(ONE);
    await ana.saved();
    ana.elements.set("task", "new");
    const seen: boolean[] = [];
    for (let i = 0; i < 100 && !seen.includes(true); i += 1) {
      const isSafe = ana.safe() === 2;
      const { whole, recent } = await inRoom(({ kv }) => ({
        whole: kv.get<Uint8Array>("whole"),
        recent: kv.get<Uint8Array>("recent"),
      }));
      const isWritten = [whole, recent].some((part) => part && "task" in decoded(part));
      if (isSafe) expect(isWritten).toBe(true);
      seen.push(isSafe);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    // It was looked at before and after.
    expect(seen).toContain(false);
    expect(seen).toContain(true);
  });

  it("[H22-08] two hundred small changes are confirmed with far fewer writes", async () => {
    const ana = await open(ONE);
    await ana.saved();
    const writes: string[] = [];
    await inRoom((storage) => {
      const { kv } = storage;
      const [put, remove, setAlarm] = [kv.put.bind(kv), kv.delete.bind(kv), storage.setAlarm.bind(storage)];
      Object.defineProperties(kv, {
        put: { value: (key: string, value: unknown) => (writes.push(key), put(key, value)) },
        delete: { value: (key: string) => (writes.push(key), remove(key)) },
      });
      Object.defineProperty(storage, "kv", { value: kv });
      Object.defineProperty(storage, "setAlarm", {
        value: (time: number) => (writes.push("alarm"), setAlarm(time)),
      });
    });
    const started = Date.now();
    for (let i = 0; i < 200; i += 1) {
      ana.elements.set(`e${i % 20}`, String(i));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await ana.saved();
    const seconds = (Date.now() - started) / 1000;
    expect(Object.keys((await live()) as object)).toHaveLength(20);
    // One for each 2 seconds, and the first; then, once, what there is to take to Postgres and its alarm.
    expect(writes).toContain("recent");
    expect(writes.length).toBeLessThanOrEqual(Math.ceil(seconds / 2) + 4);
  });

  it("[H22-09] a change that would take it over the limit is not taken, and only its sender is closed", async () => {
    const near = new Y.Doc();
    near.getMap("elements").set("big", "x".repeat(MAX_DOCUMENT_BYTES - 1000));
    await prepare(ONE, Y.encodeStateAsUpdate(near));
    const [ana, ben] = [await open(ONE), await open(ONE)];
    await expect.poll(() => ana.elements.has("big") && ben.elements.has("big")).toBe(true);
    ben.elements.set("small", "fits");
    await ben.saved();
    await expect.poll(() => ana.elements.get("small")).toBe("fits");
    ana.elements.set("more", "y".repeat(2000));
    expect(await ana.closed).toBe(4003);
    expect(isOpen(ben)).toBe(true);
    const content = (await live()) as Record<string, string>;
    expect(Object.keys(content).sort()).toEqual(["big", "small"]);
    expect(ben.elements.has("more")).toBe(false);
    // Taking something out makes room, and then the same change goes in.
    ana.elements.delete("big");
    const again = await open(ONE, ana.doc);
    await again.saved();
    expect(Object.keys((await live()) as object).sort()).toEqual(["more", "small"]);
  });

  it("a whole document of the largest size comes in at once", async () => {
    const doc = new Y.Doc();
    doc.getMap("elements").set("big", "x".repeat(MAX_DOCUMENT_BYTES - 100));
    const ana = await open(ONE, doc);
    await ana.saved();
    const eve = await connect(ONE);
    await expect.poll(() => eve.numbers(102)).toHaveLength(1);
    const [[bytes = 0, most] = []] = eve.numbers(102);
    expect(most).toBe(MAX_DOCUMENT_BYTES);
    expect(bytes).toBeGreaterThanOrEqual(Y.encodeStateAsUpdate(doc).byteLength);
    expect(bytes).toBeLessThanOrEqual(MAX_DOCUMENT_BYTES);
  });

  it("[H22-11] what is saved through the API joins what the room has, and reaches the connections", async () => {
    const ana = await open(ONE);
    ana.elements.set("task", "room");
    const doc = new Y.Doc();
    doc.getMap("elements").set("gateway", "api");
    // There is no Postgres in this test, and that is what the API is told. The room took it all the same.
    expect(await room().save(diagram, Y.encodeStateAsUpdate(doc))).toEqual({ outcome: "unavailable" });
    const both = { task: "room", gateway: "api" };
    await expect.poll(() => contentOf(ana.doc)).toEqual(both);
    await expect.poll(live).toEqual(both);
    expect(await room().save(diagram, new Uint8Array([1, 2, 3]))).toEqual({ outcome: "invalid" });
    expect(await live()).toEqual(both);
  });

  it("when Postgres does not answer it says so, keeps everything and waits longer each time", async () => {
    const ana = await open(ONE);
    ana.elements.set("task", "kept");
    await ana.saved();
    const waits: number[] = [];
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await inRoom((storage) => {
        storage.kv.put("unsaved", { ...storage.kv.get<Unsaved>("unsaved"), at: Date.now() });
      });
      expect(await runDurableObjectAlarm(room())).toBe(true);
      const unsaved = await inRoom((storage) => storage.kv.get<Unsaved>("unsaved"));
      expect(unsaved?.failures).toBe(attempt);
      waits.push(Math.round(((unsaved?.at ?? 0) - Date.now()) / 1000));
      expect(await inRoom((storage) => storage.getAlarm())).toBe(unsaved?.at);
    }
    expect(waits).toEqual([5, 10, 20]);
    expect(ana.numbers(101)).toEqual([[1]]);
    expect(await live()).toEqual({ task: "kept" });
    // Whoever comes in meanwhile is told too, and leaving does not make it insist.
    const ben = await connect(ONE);
    await expect.poll(() => ben.numbers(101)).toEqual([[1]]);
  });
});

describe("a deletion that fails", () => {
  it("leaves the room, the document and the connections as they were", async () => {
    const ana = await open(ONE);
    ana.elements.set("task", "kept");
    await ana.saved();
    expect(await room().remove(diagram)).toEqual({ outcome: "unavailable" });
    expect(await live()).toEqual({ task: "kept" });
    expect(isOpen(ana)).toBe(true);
  });
});

describe("the connections of a room", () => {
  it("answer with the protocol alone, and never with the ticket", async () => {
    const { response } = await connect(ONE);
    expect(response.headers.get("sec-websocket-protocol")).toBe(PROTOCOL);
  });

  it("a ticket opens the room once, also after the object loses its memory", async () => {
    await prepare(ONE);
    const ticket = await ticketFor(ONE);
    const first = await askWith(ONE, ticket);
    expect(first.status).toBe(101);
    first.webSocket?.accept();
    await evictDurableObject(room());
    const again = await askWith(ONE, ticket);
    expect(again.status).toBe(401);
    expect(await again.json()).toEqual({ error: "unauthorized" });
  });

  it("[H22-14] are closed when their time is over, with what they sent already safe", async () => {
    const [ana, ben] = [await open(ONE), await open(ONE)];
    ana.elements.set("gateway", "before");
    await Promise.all([ana.saved(), ben.saved()]);
    // An hour does not fit in a test: the one of Ana is made to end now.
    await inRoom(async (storage, state) => {
      const seatOf = (socket: WebSocket) => socket.deserializeAttachment() as { received: number };
      const hers = state.getWebSockets().find((socket) => seatOf(socket).received === 2);
      hers?.serializeAttachment({ ...seatOf(hers), until: Date.now() + 300 });
      await storage.setAlarm(Date.now() + 300);
    });
    ana.elements.set("task", "last minute");
    expect(await ana.closed).toBe(4008);
    expect(ana.safe()).toBe(3);
    expect(isOpen(ben)).toBe(true);
    await expect.poll(() => ben.elements.get("task")).toBe("last minute");
    // The ticket it came in with is no longer good: it takes another.
    const back = await open(ONE);
    await expect.poll(() => back.elements.get("task")).toBe("last minute");
  });

  it("the end of each stay has its alarm, an hour after coming in", async () => {
    await connect(ONE);
    const alarm = await inRoom((storage) => storage.getAlarm());
    expect(Math.round(((alarm ?? 0) - Date.now()) / 60_000)).toBe(60);
  });

  it("with a ticket to look: it gets everything and changes nothing", async () => {
    const ana = await open(ONE);
    ana.elements.set("task", "Ana");
    await ana.saved();
    const view = { pass: { permission: "view" as const } };
    const eve = await open(ONE, new Y.Doc(), view);
    await expect.poll(() => eve.elements.get("task")).toBe("Ana");
    eve.elements.set("task", "Eve");
    expect(await eve.closed).toBe(4007);
    expect(await live()).toEqual({ task: "Ana" });
    expect(contentOf(ana.doc)).toEqual({ task: "Ana" });
  });

  it("awareness reaches the others, is asked for when someone comes in, and touches no storage", async () => {
    const ana = await connect(ONE);
    const ben = await connect(ONE);
    await expect.poll(() => ana.numbers(3)).toHaveLength(1);
    const before = await inRoom((storage) => [...storage.kv.list()].map(([key]) => key));
    const message = awareness('{"name":"Ana"}');
    ana.say(...message);
    await expect.poll(() => ben.received.at(-1)).toEqual(new Uint8Array(message));
    expect(ana.numbers(1)).toEqual([]);
    expect(await inRoom((storage) => [...storage.kv.list()].map(([key]) => key))).toEqual(before);
  });

  it("ping is answered without waking the room", async () => {
    const ana = await connect(ONE);
    ana.socket.send("ping");
    await expect.poll(() => ana.received).toContain("pong");
    const answered = await inRoom((_storage, state) => {
      const [socket] = state.getWebSockets();
      return socket && state.getWebSocketAutoResponseTimestamp(socket);
    });
    expect(answered).toBeInstanceOf(Date);
  });

  it.each<[string, string | Uint8Array, number]>([
    ["text", "hello", 1003],
    ["nothing", new Uint8Array(), 4004],
    ["a type nobody knows", new Uint8Array([9]), 4004],
    ["a step nobody knows", new Uint8Array([0, 7, 0]), 4004],
    ["a message of the room", new Uint8Array([100, 1]), 4004],
    ["a length that is not true", new Uint8Array([0, 2, 200, 1, 1]), 4004],
    ["something after the end", new Uint8Array([3, 3]), 4004],
    ["an update that is not one", updateOf(new Uint8Array([1, 2, 3])), 4004],
    ["an update cut half way", updateOf(documentWith({ task: "x" }).slice(0, -2)), 4004],
    ["an update that is good until its last byte", updateOf(documentWith({ evil: "x" }).slice(0, -1)), 4004],
    ["a state vector that is not one", updateOf(new Uint8Array([9, 1]), 0), 4004],
    ["awareness that is not JSON", new Uint8Array(awareness("{nope")), 4004],
    ["awareness that is huge", new Uint8Array(MAX_AWARENESS_BYTES + 1).fill(3, 0, 1), 4004],
    ["one byte more than the largest", new Uint8Array(MAX_MESSAGE_BYTES + 1), 4001],
  ])("whoever sends %s is closed, and the rest go on with the document as it was", async (_what, message, code) => {
    const [ana, ben] = [await open(ONE), await open(ONE)];
    ana.elements.set("task", "Ana");
    await ana.saved();
    const eve = await connect(ONE);
    const seen = ben.received.length;
    eve.socket.send(message);
    expect(await eve.closed).toBe(code);
    ana.elements.set("gateway", "still");
    await expect.poll(() => contentOf(ben.doc)).toEqual({ task: "Ana", gateway: "still" });
    // Ben got the question of whoever came in, if it was after he was counted, and the change. Nothing of Eve's.
    expect(ben.received.slice(seen).filter((m) => typeof m === "string" || (m[0] !== 0 && m[0] !== 3))).toEqual([]);
    expect(await live()).toEqual({ task: "Ana", gateway: "still" });
  });

  it("awareness over its limit is closed with 4001", async () => {
    const ana = await connect(ONE);
    const text = JSON.stringify("x".repeat(MAX_AWARENESS_BYTES));
    const size = (n: number) => [(n & 127) | 128, ((n >> 7) & 127) | 128, n >> 14];
    const bytes = new TextEncoder().encode(text);
    const inner = [1, 7, 1, ...size(bytes.length), ...bytes];
    ana.say(1, ...size(inner.length), ...inner);
    expect(await ana.closed).toBe(4001);
  });

  it("goes on when one leaves, and gives back the code of whoever leaves", async () => {
    const [ana, ben] = [await open(ONE), await open(ONE)];
    for (const code of [1000, 4900]) {
      const eve = await connect(ONE);
      eve.socket.close(code, "bye");
      expect(await eve.closed).toBe(code);
    }
    ana.elements.set("task", "x");
    await expect.poll(() => ben.elements.get("task")).toBe("x");
  });

  it("closes with 4002 whoever comes to a full room, and has room again when someone leaves", async () => {
    const inside: Awaited<ReturnType<typeof connect>>[] = [];
    for (let i = 0; i < MAX_CONNECTIONS; i += 1) inside.push(await connect(ONE));
    const late = await connect(ONE);
    expect(await late.closed).toBe(4002);
    expect(late.received).toEqual([]);
    expect(inside.every(isOpen)).toBe(true);
    inside[0]?.socket.close(1000);
    await inside[0]?.closed;
    const next = await open(ONE);
    next.elements.set("task", "x");
    await next.saved();
    expect(isOpen(next)).toBe(true);
  });

  it("is the same room whatever the case of the id, and lets in a page of an allowed origin", async () => {
    const ana = await open(ONE);
    const ben = await open(ONE.toUpperCase(), new Y.Doc(), { headers: { origin: "http://127.0.0.1:4910" } });
    ana.elements.set("task", "x");
    await expect.poll(() => ben.elements.get("task")).toBe("x");
  });
});
