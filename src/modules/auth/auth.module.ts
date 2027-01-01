import type { Identify } from "../../platform/http/session.ts";
import type { Logger } from "../../platform/logger/logger.ts";
import { identify } from "./application/identify.ts";
import { meRoutes } from "./http/me-routes.ts";
import { createJwksVerifier } from "./infrastructure/jwks-verifier.ts";

export interface AuthOptions {
  issuer: string;
  audience: string;
}

export function createAuthModule({ issuer, audience, logger }: AuthOptions & { logger: Logger }) {
  const verifier = createJwksVerifier({ issuer, audience });
  return {
    routes: meRoutes(),
    identify: ((authorization) =>
      identify(authorization, verifier, (cause) => logger.info("session_rejected", { cause }))) satisfies Identify,
  };
}
