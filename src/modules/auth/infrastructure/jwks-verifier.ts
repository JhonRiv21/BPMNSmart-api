import { createRemoteJWKSet, customFetch, errors, jwtVerify } from "jose";
import { UnavailableError } from "../../../platform/unavailable.ts";
import type { TokenVerifier } from "../ports/token-verifier.ts";

export interface JwksOptions {
  issuer: string;
  audience: string;
  fetch?: typeof fetch;
}

export class IssuerUnavailableError extends UnavailableError {
  constructor(code: string) {
    super("The issuer of the sessions", code);
  }
}

// How often a key nobody knows may make this isolate ask the issuer again, and how long it is left alone once it fails.
// Without them, whoever sends made-up tokens would be calling the issuer through us.
const UNKNOWN_KEY_COOLDOWN_MS = 30_000;
const FAILURE_COOLDOWN_MS = 5_000;
const TIMEOUT_MS = 3_000;
// What the library says when the answer of the issuer is no good. Every other code speaks of the token.
const ISSUER_FAULT = new Set(["ERR_JOSE_GENERIC", "ERR_JWKS_INVALID", "ERR_JWKS_TIMEOUT"]);
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function createJwksVerifier({ issuer, audience, fetch: call = (...args) => fetch(...args) }: JwksOptions) {
  let failedAt = Number.NEGATIVE_INFINITY;
  const keys = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`), {
    cooldownDuration: UNKNOWN_KEY_COOLDOWN_MS,
    timeoutDuration: TIMEOUT_MS,
    [customFetch]: async (url, options) => {
      if (Date.now() < failedAt + FAILURE_COOLDOWN_MS) throw new IssuerUnavailableError("COOLDOWN");
      try {
        const response = await call(url, options);
        if (response.status !== 200) throw new IssuerUnavailableError(`HTTP_${response.status}`);
        return Response.json(await response.json());
      } catch (error) {
        failedAt = Date.now();
        throw error instanceof IssuerUnavailableError ? error : new IssuerUnavailableError("NO_ANSWER");
      }
    },
  });

  return {
    async verify(token) {
      try {
        const { payload } = await jwtVerify(token, keys, {
          algorithms: ["ES256"],
          issuer,
          audience,
          requiredClaims: ["exp", "sub"],
        });
        // Nobody could ever come back to what an anonymous session saves.
        if (payload["is_anonymous"]) return { cause: "anonymous" };
        // The library takes it for text and does not look: a list with an id inside would pass the expression alone.
        return typeof payload.sub === "string" && UUID.test(payload.sub)
          ? { userId: payload.sub }
          : { cause: "sub_not_uuid" };
      } catch (error) {
        if (!(error instanceof errors.JOSEError)) throw error;
        if (ISSUER_FAULT.has(error.code)) throw new IssuerUnavailableError(error.code);
        return { cause: error.code };
      }
    },
  } satisfies TokenVerifier;
}
