import { expect, it } from "vitest";
import { createTickets } from "../ticket.ts";
import { ANA, ONE } from "./client.ts";

const [before, now, unknown] = ["b".repeat(32), "n".repeat(32), "u".repeat(32)];
const pass = { userId: ANA, ownerId: ANA, diagramId: ONE, permission: "view" } as const;

it("changing the secret throws nobody out while the one before is still taken", async () => {
  const old = await createTickets([before]).issue(pass);
  expect(await createTickets([now, before]).verify(old, ONE)).toMatchObject({ pass });
  expect(await createTickets([now]).verify(old, ONE)).toEqual({ cause: "ERR_JWS_SIGNATURE_VERIFICATION_FAILED" });
  // The new ones are signed with the new one.
  const fresh = await createTickets([now, before]).issue(pass);
  expect(await createTickets([now]).verify(fresh, ONE)).toMatchObject({ pass });
  expect(await createTickets([unknown, before]).verify(fresh, ONE)).toHaveProperty("cause");
});

it("each ticket is another one, and lasts a minute", async () => {
  const tickets = createTickets([now]);
  const read = async () => {
    const result = await tickets.verify(await tickets.issue(pass), ONE);
    if (!("pass" in result)) throw new Error(result.cause);
    return result.pass;
  };
  const [one, two] = [await read(), await read()];
  expect(one.ticketId).not.toBe(two.ticketId);
  expect(one.expiresAt - Date.now()).toBeGreaterThan(58_000);
  expect(one.expiresAt - Date.now()).toBeLessThanOrEqual(61_000);
});
