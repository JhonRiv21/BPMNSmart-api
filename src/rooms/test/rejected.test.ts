import { listDurableObjectIds } from "cloudflare:test";
import { SignJWT } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TICKET_SECONDS } from "../ticket.ts";
import { PROTOCOL } from "../limits.ts";
import { ANA, ask, askWith, bindings, ONE, OTHER, rooms, ticketFor } from "./client.ts";

afterEach(() => vi.useRealTimers());

// Alone in its file: the storage is isolated per file, so any room listed here was created by a rejected request.
describe("what does not get into a room", () => {
  const upgrade = { upgrade: "websocket" };
  const refused = async (response: Response, status: number, error: string) => {
    expect(response.status).toBe(status);
    expect(response.webSocket).toBeNull();
    expect(await response.json()).toEqual({ error });
    expect(await listDurableObjectIds(rooms)).toEqual([]);
  };

  it.each(["1", "not-a-uuid", `${ONE}0`, "%00", "..%2Fhealth"])("the id %s", async (id) => {
    await refused(await askWith(id, await ticketFor(ONE)), 400, "invalid_request");
  });

  it("a request that is not a WebSocket", async () => {
    await refused(await ask(ONE), 426, "upgrade_required");
  });

  it.each(["https://evil.example", "null"])("a page of the origin %s", async (origin) => {
    await refused(await askWith(ONE, await ticketFor(ONE), { origin }), 403, "origin_not_allowed");
  });

  const signed = (key = bindings.ROOM_TICKET_SECRET, claims = {}) =>
    new SignJWT({ diagram: ONE, owner: ANA, permission: "edit", jti: crypto.randomUUID(), ...claims })
      .setProtectedHeader({ alg: "HS256" })
      .setAudience("room")
      .setSubject(ANA)
      .setExpirationTime("1 minute")
      .sign(new TextEncoder().encode(key));
  it.each<[string, () => Promise<string>]>([
    ["of another diagram", () => ticketFor(OTHER)],
    [
      "that expired",
      async () => {
        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - (TICKET_SECONDS + 1) * 1000 });
        const ticket = await ticketFor(ONE);
        vi.useRealTimers();
        return ticket;
      },
    ],
    [
      "altered to say that it may edit",
      async () => {
        const [header, , signature] = (await ticketFor(ONE, { permission: "view" })).split(".");
        const [, body] = (await ticketFor(ONE)).split(".");
        return [header, body, signature].join(".");
      },
    ],
    ["signed with another secret", () => signed("x".repeat(40))],
    ["with a permission nobody knows", () => signed(undefined, { permission: "own" })],
    ["that is not one", () => Promise.resolve("hello")],
  ])("[H22-04] a ticket %s", async (_what, build) => {
    await refused(await askWith(ONE, await build()), 401, "unauthorized");
  });

  it("[H22-04] nobody without a ticket, or that does not speak the protocol", async () => {
    const ticket = await ticketFor(ONE);
    for (const protocol of [
      undefined,
      PROTOCOL,
      `ticket.${ticket}`,
      `other, ticket.${ticket}`,
      `${PROTOCOL}, ${ticket}`,
    ])
      await refused(
        await ask(ONE, { ...upgrade, ...(protocol ? { "sec-websocket-protocol": protocol } : {}) }),
        401,
        "unauthorized",
      );
    // In the address it is not looked at: addresses are written in logs.
    await refused(await ask(`${ONE}?ticket=${ticket}`, upgrade), 401, "unauthorized");
  });

  it("whoever brings a good one and finds no database: nothing is kept", async () => {
    const response = await askWith(ONE, await ticketFor(ONE));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "service_unavailable" });
  });
});
