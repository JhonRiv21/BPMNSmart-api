import { evictDurableObject, reset } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_CONNECTIONS, MAX_MESSAGE_BYTES } from "../limits.ts";
import { enter, ONE, OTHER, rooms } from "./client.ts";

afterEach(() => reset());

describe("room of a diagram", () => {
  it("relays a message to the others in the room, not to its sender nor to another room", async () => {
    const [ana, ben, eve] = [await enter(ONE), await enter(ONE), await enter(OTHER)];
    ana.say(1, 2, 3);
    await expect.poll(() => ben.received).toEqual([[1, 2, 3]]);
    // A round trip the other way: whatever Ana or Eve were going to get by mistake has had its time to arrive.
    ben.say(4);
    await expect.poll(() => ana.received).toEqual([[4]]);
    expect(ben.received).toEqual([[1, 2, 3]]);
    expect(eve.received).toEqual([]);
  });

  it("keeps its connections when the object leaves memory between two messages", async () => {
    const [ana, ben] = [await enter(ONE), await enter(ONE)];
    await evictDurableObject(rooms.getByName(ONE), { webSockets: "hibernate" });
    ana.say(7);
    await expect.poll(() => ben.received).toEqual([[7]]);
  });

  it("goes on when one of its connections leaves", async () => {
    const [ana, ben, eve] = [await enter(ONE), await enter(ONE), await enter(ONE)];
    ben.socket.close(1000, "bye");
    await ben.closed;
    ana.say(5);
    await expect.poll(() => eve.received).toEqual([[5]]);
  });

  it("closes the connection that sends text and relays nothing of it", async () => {
    const [ana, ben] = [await enter(ONE), await enter(ONE)];
    ana.socket.send("hello");
    expect(await ana.closed).toBe(1003);
    expect(ben.received).toEqual([]);
  });

  it("gives back the code of whoever leaves", async () => {
    for (const code of [1000, 4000]) {
      const ana = await enter(ONE);
      ana.socket.close(code, "bye");
      expect(await ana.closed).toBe(code);
    }
  });

  it("relays a message of the largest size and closes with 4001 whoever sends one byte more", async () => {
    const [ana, ben] = [await enter(ONE), await enter(ONE)];
    ana.socket.send(new Uint8Array(MAX_MESSAGE_BYTES));
    await expect.poll(() => ben.received.length).toBe(1);
    ana.socket.send(new Uint8Array(MAX_MESSAGE_BYTES + 1));
    expect(await ana.closed).toBe(4001);
    // Ben is still there, and the message that was too big never reached him.
    const eve = await enter(ONE);
    eve.say(6);
    await expect.poll(() => ben.received.length).toBe(2);
    expect(ben.received[1]).toEqual([6]);
  });

  it("closes with 4002 whoever comes to a full room, and has room again when someone leaves", async () => {
    const inside: Awaited<ReturnType<typeof enter>>[] = [];
    for (let i = 0; i < MAX_CONNECTIONS; i += 1) inside.push(await enter(ONE));
    const late = await enter(ONE);
    expect(await late.closed).toBe(4002);
    // Nobody inside lost anything, and another diagram is not affected.
    inside[0]?.say(1);
    await expect.poll(() => inside.at(-1)?.received).toEqual([[1]]);
    expect(late.received).toEqual([]);
    const elsewhere = await enter(OTHER);
    inside[0]?.socket.close(1000);
    await inside[0]?.closed;
    const next = await enter(ONE);
    next.say(2);
    await expect.poll(() => inside.at(-1)?.received).toEqual([[1], [2]]);
    expect(elsewhere.socket.readyState).toBe(WebSocket.OPEN);
  });

  it("is the same room whatever the case of the id", async () => {
    const [ana, ben] = [await enter(ONE), await enter(ONE.toUpperCase())];
    ana.say(9);
    await expect.poll(() => ben.received).toEqual([[9]]);
  });

  it("lets in a page of an allowed origin", async () => {
    await enter(ONE, { origin: "http://127.0.0.1:4910" });
  });
});
