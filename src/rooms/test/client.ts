import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";
import type { Env } from "../../platform/config/env.ts";

export const ONE = "7d9f3c1e-0b52-4c1a-9a57-3f0c2f4b1a01";
export const OTHER = "7d9f3c1e-0b52-4c1a-9a57-3f0c2f4b1a02";
export const rooms = (env as unknown as Env).ROOMS;
const worker = (exports as unknown as { default: Fetcher }).default;

export const ask = (id: string, headers: Record<string, string> = {}) =>
  worker.fetch(`http://api.test/rooms/${id}`, { headers });

export async function enter(id: string, headers: Record<string, string> = {}) {
  const { status, webSocket } = await ask(id, { upgrade: "websocket", ...headers });
  expect(status).toBe(101);
  if (!webSocket) throw new Error("the answer brought no socket");
  webSocket.binaryType = "arraybuffer";
  const received: number[][] = [];
  const closed = new Promise<number>((resolve) => webSocket.addEventListener("close", (e) => resolve(e.code)));
  webSocket.addEventListener("message", (e) => {
    received.push([...new Uint8Array(e.data as ArrayBuffer)]);
  });
  webSocket.accept();
  return { socket: webSocket, received, closed, say: (...bytes: number[]) => webSocket.send(new Uint8Array(bytes)) };
}
