export interface Config {
  databaseUrl: string;
  preparedStatements: boolean;
  webOrigins: string[];
}

export interface Variables {
  DATABASE_URL?: string;
  PREPARED_STATEMENTS?: string;
  WEB_ORIGINS?: string;
}

// Errors name the variable and never repeat its value.
export function loadConfig(variables: Variables): Config {
  const databaseUrl = variables.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is missing");

  const prepared = variables.PREPARED_STATEMENTS ?? "true";
  if (prepared !== "true" && prepared !== "false") throw new Error("PREPARED_STATEMENTS must be true or false");

  const webOrigins = (variables.WEB_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (webOrigins.length === 0) throw new Error("WEB_ORIGINS is missing");
  if (!webOrigins.every(isOrigin)) throw new Error("WEB_ORIGINS must list full origins, without paths or wildcards");

  return { databaseUrl, preparedStatements: prepared === "true", webOrigins };
}

function isOrigin(value: string): boolean {
  return !value.includes("*") && URL.canParse(value) && new URL(value).origin === value;
}
