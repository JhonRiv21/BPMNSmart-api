// `cause` is a code for the log. Nobody outside learns it.
export type Verdict = { userId: string } | { cause: string };

export interface TokenVerifier {
  // Rejects only when it cannot tell, because whoever signs the sessions does not answer.
  verify(token: string): Promise<Verdict>;
}
