import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startWorker } from "./stack.ts";

let worker: Awaited<ReturnType<typeof startWorker>>;
beforeAll(async () => {
  worker = await startWorker();
});
afterAll(() => worker.server.close());

const ONE = "0f6a2a86-7f0e-4a35-8a44-5e4a3f9f0001";
const OTHER = "0f6a2a86-7f0e-4a35-8a44-5e4a3f9f0002";

async function connect(diagramId: string) {
  const url = new URL(`/rooms/${diagramId}`, worker.url);
  url.protocol = "ws:";
  const socket = new WebSocket(url);
  socket.binaryType = "arraybuffer";
  const received: string[] = [];
  socket.addEventListener("message", (event) => {
    received.push(Buffer.from(event.data as ArrayBuffer).toString());
  });
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve);
    socket.addEventListener("error", reject);
  });
  return { socket, received, say: (text: string) => socket.send(Buffer.from(text)) };
}

describe("rooms over real connections", () => {
  it("[H00-05] what one sends reaches the other in its room and nobody in another room", async () => {
    const [ana, ben, eve, flo] = [await connect(ONE), await connect(ONE), await connect(OTHER), await connect(OTHER)];
    ana.say("change from Ana");
    await expect.poll(() => ben.received).toEqual(["change from Ana"]);
    // The other room works, and its own message is the only one that got to it.
    flo.say("change from Flo");
    await expect.poll(() => eve.received).toEqual(["change from Flo"]);
    ben.say("change from Ben");
    await expect.poll(() => ana.received).toEqual(["change from Ben"]);
    expect(eve.received).toEqual(["change from Flo"]);
    expect(flo.received).toEqual([]);
    for (const { socket } of [ana, ben, eve, flo]) socket.close();
  });

  it("whoever leaves gets a clean goodbye", async () => {
    const { socket } = await connect(ONE);
    const closed = new Promise<CloseEvent>((resolve) => socket.addEventListener("close", resolve));
    socket.close(1000);
    expect((await closed).wasClean).toBe(true);
  });
});
