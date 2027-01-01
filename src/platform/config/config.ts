export interface Config {
  // Who signs the sessions, and for whom: what a token must say to be taken.
  auth: { issuer: string; audience: string };
  databaseUrl: string;
  preparedStatements: boolean;
  webOrigins: string[];
}

export interface Variables {
  AUTH_AUDIENCE?: string;
  AUTH_ISSUER?: string;
  DATABASE_URL?: string;
  PREPARED_STATEMENTS?: string;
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

  return { auth: { issuer, audience }, databaseUrl, preparedStatements: prepared === "true", webOrigins };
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
