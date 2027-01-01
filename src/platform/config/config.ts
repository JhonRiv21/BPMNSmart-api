export interface Config {
  // Who signs the sessions, and for whom: what a token must say to be taken.
  auth: { issuer: string; audience: string };
  databaseUrl: string;
  preparedStatements: boolean;
  // The first signs the tickets of the rooms; the other, when there is one, is the one before, still taken.
  ticketSecrets: string[];
  webOrigins: string[];
}

export interface Variables {
  AUTH_AUDIENCE?: string;
  AUTH_ISSUER?: string;
  DATABASE_URL?: string;
  PREPARED_STATEMENTS?: string;
  ROOM_TICKET_SECRET?: string;
  ROOM_TICKET_SECRET_PREVIOUS?: string;
  WEB_ORIGINS?: string;
}

// Names the variable that is wrong and never repeats its value.
export class ConfigurationError extends Error {
  readonly variable: keyof Variables;

  constructor(variable: keyof Variables, problem: string) {
    super(`${variable} ${problem}`);
    this.variable = variable;
  }
}

// As many bytes as the signature has: with fewer, it is the secret that gets guessed.
const SECRET_LENGTH = 32;
const TOO_SHORT = `must have at least ${SECRET_LENGTH} characters`;

export function loadConfig(variables: Variables): Config {
  const databaseUrl = variables.DATABASE_URL;
  if (!databaseUrl) throw new ConfigurationError("DATABASE_URL", "is missing");

  const prepared = variables.PREPARED_STATEMENTS ?? "true";
  if (prepared !== "true" && prepared !== "false")
    throw new ConfigurationError("PREPARED_STATEMENTS", "must be true or false");

  const webOrigins = (variables.WEB_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (webOrigins.length === 0) throw new ConfigurationError("WEB_ORIGINS", "is missing");
  if (!webOrigins.every(isOrigin))
    throw new ConfigurationError("WEB_ORIGINS", "must list full origins, without paths or wildcards");

  const issuer = variables.AUTH_ISSUER;
  if (!issuer) throw new ConfigurationError("AUTH_ISSUER", "is missing");
  if (!isIssuer(issuer))
    throw new ConfigurationError(
      "AUTH_ISSUER",
      "must be an https address without a final slash (http only on 127.0.0.1)",
    );
  const audience = variables.AUTH_AUDIENCE;
  if (!audience) throw new ConfigurationError("AUTH_AUDIENCE", "is missing");

  const { ROOM_TICKET_SECRET: secret, ROOM_TICKET_SECRET_PREVIOUS: previous } = variables;
  if (!secret) throw new ConfigurationError("ROOM_TICKET_SECRET", "is missing");
  if (secret.length < SECRET_LENGTH) throw new ConfigurationError("ROOM_TICKET_SECRET", TOO_SHORT);
  if (previous && previous.length < SECRET_LENGTH)
    throw new ConfigurationError("ROOM_TICKET_SECRET_PREVIOUS", TOO_SHORT);

  return {
    auth: { issuer, audience },
    databaseUrl,
    preparedStatements: prepared === "true",
    ticketSecrets: previous ? [secret, previous] : [secret],
    webOrigins,
  };
}

function isOrigin(value: string): boolean {
  return !value.includes("*") && URL.canParse(value) && new URL(value).origin === value;
}

// Its keys are fetched from there: over plain http, anyone on the way could hand over their own.
function isIssuer(value: string): boolean {
  if (!URL.canParse(value) || value.endsWith("/")) return false;
  const { protocol, hostname, search, hash } = new URL(value);
  return (protocol === "https:" || (protocol === "http:" && hostname === "127.0.0.1")) && search === "" && hash === "";
}
