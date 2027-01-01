import type { TokenVerifier } from "../ports/token-verifier.ts";

export async function identify(
  authorization: string | undefined,
  verifier: TokenVerifier,
  onRejected: (cause: string) => void,
): Promise<string | undefined> {
  const token = /^Bearer +(\S+)$/i.exec(authorization ?? "")?.[1];
  const verdict = token ? await verifier.verify(token) : { cause: "no_token" };
  if ("userId" in verdict) return verdict.userId;
  onRejected(verdict.cause);
  return undefined;
}
