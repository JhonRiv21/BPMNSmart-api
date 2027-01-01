// Something the API depends on does not answer. It is nobody's fault on the other side: the answer is a 503, to retry.
export class UnavailableError extends Error {
  readonly code: string;

  constructor(what: string, code: string) {
    super(`${what} is unavailable`);
    this.code = code;
  }
}
