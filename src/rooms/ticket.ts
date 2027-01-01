import { errors, jwtVerify, SignJWT } from "jose";
import { z } from "zod";
import type { Pass } from "./ports.ts";

// Long enough to connect, and nothing else.
export const TICKET_SECONDS = 60;
const AUDIENCE = "room";
const ALGORITHM = "HS256";

const Claims = z.object({
  jti: z.uuid(),
  sub: z.uuid(),
  exp: z.number(),
  diagram: z.uuid(),
  owner: z.uuid(),
  permission: z.enum(["view", "edit"]),
});

export interface Tickets {
  issue(pass: Omit<Pass, "ticketId" | "expiresAt">): Promise<string>;
  // What it says, or why it is no good.
  verify(ticket: string, diagramId: string): Promise<{ pass: Pass } | { cause: string }>;
}

// It signs with the first secret and takes any of them, so that one can be changed without throwing anybody out.
export function createTickets(secrets: readonly string[]): Tickets {
  const keys = secrets.map((secret) => new TextEncoder().encode(secret));
  return {
    issue({ userId, diagramId, ownerId, permission }) {
      const [key] = keys;
      if (!key) throw new Error("There is no secret to sign tickets with");
      return new SignJWT({ diagram: diagramId, owner: ownerId, permission })
        .setProtectedHeader({ alg: ALGORITHM })
        .setAudience(AUDIENCE)
        .setSubject(userId)
        .setJti(crypto.randomUUID())
        .setExpirationTime(Math.floor(Date.now() / 1000) + TICKET_SECONDS)
        .sign(key);
    },

    async verify(ticket, diagramId) {
      let cause = "no_secret";
      for (const key of keys) {
        try {
          const { payload } = await jwtVerify(ticket, key, { algorithms: [ALGORITHM], audience: AUDIENCE });
          const claims = Claims.safeParse(payload);
          if (!claims.success) return { cause: "claims" };
          const { jti, sub, exp, diagram, owner, permission } = claims.data;
          if (diagram !== diagramId) return { cause: "another_diagram" };
          return {
            pass: { ticketId: jti, userId: sub, diagramId, ownerId: owner, permission, expiresAt: exp * 1000 },
          };
        } catch (error) {
          if (!(error instanceof errors.JOSEError)) throw error;
          cause = error.code;
          if (!(error instanceof errors.JWSSignatureVerificationFailed)) break;
        }
      }
      return { cause };
    },
  };
}
