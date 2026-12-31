import { evictDurableObject, reset } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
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

  it("is the same room whatever the case of the id", async () => {
    const [ana, ben] = [await enter(ONE), await enter(ONE.toUpperCase())];
    ana.say(9);
    await expect.poll(() => ben.received).toEqual([[9]]);
  });

  it("lets in a page of an allowed origin", async () => {
    await enter(ONE, { origin: "http://127.0.0.1:4910" });
  });
});
