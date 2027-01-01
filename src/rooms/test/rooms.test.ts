import { evictDurableObject, reset, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  MAX_AWARENESS_BYTES,
  MAX_CONNECTIONS,
  MAX_DOCUMENT_BYTES,
  MAX_ENTRIES_PER_MINUTE,
  MAX_MESSAGE_BYTES,
  MAX_REQUESTS_PER_MINUTE,
  MAX_WAITING_MS,
  PROTOCOL,
  WRITE_SPACING_MS,
} from "../limits.ts";
import type { RoomContents } from "../ports.ts";
import type { Saving } from "../room-store.ts";
import { ANA, askWith, connect, ONE, open, OTHER, prepare, rooms, ticketFor } from "./client.ts";
import { contentOf, decoded, documentWith, listen, updateOf } from "./yjs-client.ts";

const diagram = { diagramId: ONE, ownerId: ANA };
const room = () => rooms.getByName(ONE);
const live = async () => {
  const result = await room().read(diagram);
  return result.outcome === "read" && result.content ? decoded(result.content) : result;
};
const inRoom = <T>(look: (storage: DurableObjectStorage, state: DurableObjectState) => T | Promise<T>) =>
  runInDurableObject(room(), (_room, state) => look(state.storage, state));
// What Postgres would answer. Without this, that nobody is there.
const pretend = (contents: Partial<RoomContents>) =>
  runInDurableObject(room(), (it) => {
    Object.defineProperty(it, "contents", { value: contents, configurable: true });
  });
// A long text put in at once, which each letter taken out makes grow by more than what the change weighs.
const longText = (bytes: number) => {
  const doc = new Y.Doc();
  doc.getText("t").insert(0, "x".repeat(bytes));
  return doc;
};
const weightOf = (doc: Y.Doc) => Y.encodeStateAsUpdate(doc).byteLength;
const isOpen = ({ socket }: { socket: WebSocket }) => socket.readyState === WebSocket.OPEN;
// An awareness message of one client, as y-protocols writes it.
const awareness = (json: string) => {
  const text = new TextEncoder().encode(json);
  return [1, text.length + 4, 1, 7, 1, text.length, ...text];
};

// For what has to wait for the next write.
const SPACED = { timeout: 5_000 };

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
      expect(await inRoom((storage) => storage.kv.get<Saving>("saving")?.at)).toBeDefined();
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

  it("[H22-09] small deletions in a long text do not take it over the limit either", async () => {
    const ana = await open(ONE, longText(MAX_DOCUMENT_BYTES - 5_030));
    await ana.saved();
    for (let i = 0; i < 400; i += 1) ana.doc.getText("t").delete(10 + i * 50, 1);
    expect(await ana.closed).toBe(4003);
    const result = await room().read(diagram);
    const bytes = result.outcome === "read" ? (result.content?.byteLength ?? 0) : 0;
    expect(bytes).toBeGreaterThan(MAX_DOCUMENT_BYTES - 5_000);
    expect(bytes).toBeLessThanOrEqual(MAX_DOCUMENT_BYTES);
    const eve = await connect(ONE);
    await expect.poll(() => eve.numbers(102)[0]?.[0]).toBeGreaterThanOrEqual(bytes);
  });

  it("a document that is already over the limit only takes what makes it smaller, and gets to Postgres", async () => {
    const doc = longText(MAX_DOCUMENT_BYTES + 20_000);
    await prepare(ONE, Y.encodeStateAsUpdate(doc));
    const saved: number[] = [];
    await pretend({ save: (_diagram, content) => (saved.push(content.byteLength), Promise.resolve(new Date())) });
    const ana = await open(ONE, doc);
    await expect.poll(() => ana.numbers(102)).toEqual([[weightOf(doc), MAX_DOCUMENT_BYTES]]);
    ana.doc.getText("t").delete(0, 10_000);
    await ana.saved();
    expect(await room().save(diagram, documentWith({ more: "x" }))).toEqual({ outcome: "too_large" });
    expect(saved).toEqual([]);
    expect(await runDurableObjectAlarm(room())).toBe(true);
    // The alarm went off before its time: it only looked.
    await inRoom((storage) => storage.kv.put("saving", { at: 1, failures: 0, requests: [] }));
    await runDurableObjectAlarm(room());
    expect(saved).toEqual([weightOf(ana.doc)]);
    // It frees less than what it takes to note it down, and it goes in all the same.
    const before = weightOf(ana.doc);
    ana.doc.getText("t").delete(500, 1);
    await ana.saved();
    expect(weightOf(ana.doc)).toBeGreaterThan(before);
    ana.elements.set("more", "x");
    expect(await ana.closed).toBe(4003);
  });

  it("[H22-09] changes that depend on others that never come take no place, and not much of them is kept", async () => {
    const ana = await open(ONE);
    ana.elements.set("task", "seen");
    await ana.saved();
    const incomplete = (weight: number) => {
      const changes: Uint8Array[] = [];
      const doc = new Y.Doc();
      doc.on("update", (update: Uint8Array) => changes.push(update));
      doc.getMap("junk").set("a", "1");
      doc.getMap("junk").set("b", "z".repeat(weight));
      return changes as [Uint8Array, Uint8Array];
    };
    const evil = await connect(ONE);
    evil.socket.send(updateOf(incomplete(2_096_800)[1]));
    expect(await evil.closed).toBe(4011);
    expect(await room().save(diagram, incomplete(100_000)[1])).toEqual({ outcome: "incomplete" });
    // A little is kept, and is nobody's trouble: neither those inside nor whoever comes in get it.
    const [first, second] = incomplete(60_000);
    const eve = await connect(ONE);
    const seen = ana.received.length;
    eve.socket.send(updateOf(second));
    await expect.poll(() => eve.numbers(100), SPACED).toEqual([[1]]);
    expect(ana.received.slice(seen).filter((message) => message[0] === 0)).toEqual([]);
    const read = await room().read(diagram);
    expect(read.outcome === "read" && read.content).toEqual(new Uint8Array(Y.encodeStateAsUpdate(ana.doc)));
    const rest = MAX_DOCUMENT_BYTES - weightOf(ana.doc) - 200;
    ana.elements.set("big", "x".repeat(rest));
    await ana.saved();
    ana.elements.delete("big");
    await ana.saved();
    // And it is there when what it waited for comes, also after losing the memory.
    await evictDurableObject(room(), { webSockets: "hibernate" });
    eve.socket.send(updateOf(first));
    await expect.poll(() => String(ana.doc.getMap("junk").get("b") ?? "").length, SPACED).toBe(60_000);
  });

  it("what has waited for an hour is forgotten with the next write, and not before", async () => {
    const changes: Uint8Array[] = [];
    const doc = new Y.Doc();
    doc.on("update", (update: Uint8Array) => changes.push(update));
    for (const key of ["a", "b", "c"]) doc.getMap("junk").set(key, key);
    const [first, second, third] = changes as [Uint8Array, Uint8Array, Uint8Array];
    const stored = () =>
      inRoom(({ kv }) => {
        const copy = new Y.Doc();
        for (const key of ["whole", "recent"]) {
          const part = kv.get<Uint8Array>(key);
          if (part) Y.applyUpdate(copy, part);
        }
        return copy.store.pendingStructs !== null;
      });
    const age = (ms: number) =>
      inRoom(({ kv }) => {
        kv.put("waiting", (kv.get<number>("waiting") ?? NaN) - ms);
      });
    const ana = await open(ONE);
    await ana.saved();
    ana.socket.send(updateOf(second));
    await expect.poll(() => inRoom(({ kv }) => kv.get("waiting")), SPACED).toBeTypeOf("number");
    await age(MAX_WAITING_MS - 30_000);
    ana.elements.set("task", "1");
    await expect.poll(live, SPACED).toEqual({ task: "1" });
    await expect
      .poll(() => inRoom(({ kv }) => decoded(kv.get<Uint8Array>("recent") ?? new Uint8Array([0, 0]))), SPACED)
      .toEqual({
        task: "1",
      });
    expect(await stored()).toBe(true);
    // Something else that starts to wait starts the hour again, for all of it.
    await age(60_000);
    ana.socket.send(updateOf(third));
    await expect
      .poll(() => inRoom(({ kv }) => (kv.get<number>("waiting") ?? 0) > Date.now() - 30_000), SPACED)
      .toBe(true);
    expect(await stored()).toBe(true);
    await age(MAX_WAITING_MS + 1_000);
    ana.elements.set("task", "2");
    await expect.poll(stored, SPACED).toBe(false);
    expect(await inRoom(({ kv }) => kv.get("waiting"))).toBeUndefined();
    expect(await live()).toEqual({ task: "2" });
    // Whoever has it all can still bring it.
    await room().save(diagram, Y.encodeStateAsUpdate(doc));
    await room().save(diagram, first);
    await expect.poll(() => ana.doc.getMap("junk").toJSON(), SPACED).toEqual({ a: "a", b: "b", c: "c" });
  });

  it("when Postgres refuses the document it says so once, does not insist, and the next change tries again", async () => {
    let answer: Date | "refused" = "refused";
    let asked = 0;
    const ana = await open(ONE);
    await pretend({ save: () => ((asked += 1), Promise.resolve(answer)) });
    const saveNow = async () => {
      await inRoom((storage) => {
        const saving = storage.kv.get<Saving>("saving");
        if (saving?.at !== undefined) storage.kv.put("saving", { ...saving, at: 1 });
      });
      await runDurableObjectAlarm(room());
    };
    ana.elements.set("task", "kept");
    await ana.saved();
    await saveNow();
    await saveNow();
    expect(asked).toBe(1);
    expect(await live()).toEqual({ task: "kept" });
    const ben = await open(ONE);
    await expect.poll(() => ben.numbers(101)).toEqual([[2]]);
    ana.elements.set("task", "again");
    await ana.saved();
    await saveNow();
    expect(asked).toBe(2);
    expect(await room().save(diagram, documentWith({ gateway: "api" }))).toEqual({ outcome: "refused" });
    answer = new Date();
    ana.elements.set("task", "better");
    await ana.saved();
    await saveNow();
    await expect.poll(() => ana.numbers(101)).toEqual([[2], [0]]);
  });

  it("writes again the whole once the changes weigh enough, and loses nothing", async () => {
    const ana = await open(ONE);
    const sizes = () => inRoom(({ kv }) => ["whole", "recent"].map((key) => kv.get<Uint8Array>(key)?.byteLength ?? 0));
    ana.elements.set("first", "x");
    await ana.saved();
    const [small = 0] = await sizes();
    ana.elements.set("big", "y".repeat(40_000));
    await ana.saved();
    expect(await sizes()).toEqual([small, expect.any(Number)]);
    ana.elements.set("bigger", "z".repeat(40_000));
    ana.elements.delete("first");
    await ana.saved();
    const [whole = 0, recent] = await sizes();
    expect(whole).toBeGreaterThan(80_000);
    expect(recent).toBe(0);
    await evictDurableObject(room(), { webSockets: "hibernate" });
    expect(await live()).toEqual(contentOf(ana.doc));
  });

  it("never writes twice within the spacing, whatever asks for it, until the last one leaves", async () => {
    const ana = await open(ONE);
    await pretend({ save: () => Promise.resolve(new Date()) });
    const moments: number[] = [];
    await inRoom(({ kv }) => {
      const put = kv.put.bind(kv);
      Object.defineProperty(kv, "put", {
        value: (key: string, value: unknown) => {
          if (key === "whole" || key === "recent") moments.push(Date.now());
          put(key, value);
        },
      });
    });
    await ana.saved();
    for (let i = 0; i < 4; i += 1) {
      ana.elements.set("task", String(i));
      expect(await room().save(diagram, documentWith({ [`api${i}`]: "x" }))).toMatchObject({ outcome: "saved" });
    }
    ana.elements.set("task", "last");
    await expect.poll(live).toMatchObject({ task: "last" });
    const gaps = moments.slice(1).map((moment, i) => moment - (moments[i] ?? 0));
    expect(gaps.length).toBeGreaterThanOrEqual(3);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(WRITE_SPACING_MS);
    const before = moments.length;
    ana.socket.close(1000);
    await ana.closed;
    await expect.poll(() => moments.length, { timeout: 1_000 }).toBe(before + 1);
  });

  it("the API saves so many times a minute through a room, and whatever is not taken does not count", async () => {
    await prepare(ONE);
    await pretend({ save: () => Promise.resolve(new Date()) });
    const save = (content: Uint8Array) => room().save(diagram, content);
    expect(await save(new Uint8Array([1, 2, 3]))).toEqual({ outcome: "invalid" });
    const content = documentWith({ task: "x" });
    for (let i = 0; i < MAX_REQUESTS_PER_MINUTE; i += 1)
      expect(await save(content)).toMatchObject({ outcome: "saved" });
    await evictDurableObject(room());
    // The first of them leaves the minute in 23 seconds.
    await inRoom(({ kv }) => {
      const saving = kv.get<Saving>("saving");
      const [, ...others] = saving?.requests ?? [];
      kv.put("saving", { ...saving, requests: [Date.now() - 37_000, ...others] });
    });
    const late = await save(documentWith({ late: "x" }));
    expect([22, 23]).toContain(late.outcome === "too_often" && late.seconds);
    expect(await live()).toEqual({ task: "x" });
    await inRoom(({ kv }) => {
      const saving = kv.get<Saving>("saving");
      kv.put("saving", { ...saving, requests: saving?.requests.map((moment) => moment - 60_000) });
    });
    await pretend({ save: () => Promise.resolve(new Date()) });
    expect(await save(content)).toMatchObject({ outcome: "saved" });
  });

  it("a content that is not a document opens nothing and is not copied; a good one takes its place", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 3, 4]);
    for (const content of [png, new Uint8Array([0, 0, 1, 2, 3])]) {
      await pretend({ read: () => Promise.resolve(content), save: () => Promise.resolve(new Date()) });
      expect(await room().read(diagram)).toEqual({ outcome: "unreadable" });
      const { webSocket } = await askWith(ONE, await ticketFor(ONE));
      if (!webSocket) throw new Error("the answer brought no socket");
      const ana = listen(webSocket);
      webSocket.accept();
      expect(await ana.closed).toBe(4009);
      expect(await room().save(diagram, png)).toEqual({ outcome: "invalid" });
      expect(await inRoom(({ kv }) => [...kv.list()])).toEqual([]);
    }
    expect(await room().save(diagram, documentWith({ task: "new" }))).toMatchObject({ outcome: "saved" });
    expect(await live()).toEqual({ task: "new" });
  });

  it("[H22-04] an open room does not take whoever has the owner wrong", async () => {
    const ana = await open(ONE);
    ana.elements.set("task", "Ana");
    await ana.saved();
    const wrong = { diagramId: ONE, ownerId: OTHER };
    expect(await room().read(wrong)).toEqual({ outcome: "no_diagram" });
    expect(await room().save(wrong, documentWith({ evil: "x" }))).toEqual({ outcome: "no_diagram" });
    expect(await room().remove(wrong)).toEqual({ outcome: "no_diagram" });
    expect((await askWith(ONE, await ticketFor(ONE, { ownerId: OTHER }))).status).toBe(404);
    expect(isOpen(ana)).toBe(true);
    expect(await live()).toEqual({ task: "Ana" });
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
        storage.kv.put("saving", { ...storage.kv.get<Saving>("saving"), at: Date.now() });
      });
      expect(await runDurableObjectAlarm(room())).toBe(true);
      const saving = await inRoom((storage) => storage.kv.get<Saving>("saving"));
      expect(saving?.failures).toBe(attempt);
      waits.push(Math.round(((saving?.at ?? 0) - Date.now()) / 1000));
      expect(await inRoom((storage) => storage.getAlarm())).toBe(saving?.at);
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
    const log = vi.spyOn(console, "log");
    const again = await askWith(ONE, ticket);
    expect(again.status).toBe(401);
    expect(log.mock.calls.map(([line]) => JSON.parse(String(line)) as object)).toEqual([
      { level: "info", event: "ticket_rejected", diagramId: ONE, cause: "used" },
    ]);
    log.mockRestore();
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

  it("closes with 4010 whoever comes when too many came in within a minute, without writing anything", async () => {
    await prepare(ONE);
    const entries = (from: number) =>
      Object.fromEntries(Array.from({ length: MAX_ENTRIES_PER_MINUTE }, (_, i) => [`ticket-${i}`, from]));
    await inRoom(({ kv }) => {
      kv.put("entries", entries(Date.now() - 30_000));
    });
    const late = await connect(ONE);
    expect(await late.closed).toBe(4010);
    expect(await inRoom(({ kv }) => Object.keys(kv.get<object>("entries") ?? {}))).toHaveLength(MAX_ENTRIES_PER_MINUTE);
    await inRoom(({ kv }) => {
      kv.put("entries", entries(Date.now() - 61_000));
    });
    const next = await open(ONE);
    await next.saved();
    expect(await inRoom(({ kv }) => Object.keys(kv.get<object>("entries") ?? {}))).toHaveLength(1);
  });

  it("is the same room whatever the case of the id, and lets in a page of an allowed origin", async () => {
    const ana = await open(ONE);
    const ben = await open(ONE.toUpperCase(), new Y.Doc(), { headers: { origin: "http://127.0.0.1:4910" } });
    ana.elements.set("task", "x");
    await expect.poll(() => ben.elements.get("task")).toBe("x");
  });
});
