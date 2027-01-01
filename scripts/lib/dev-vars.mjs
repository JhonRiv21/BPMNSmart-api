// Completes .dev.vars from its example: adds what is missing and never changes or prints a value that is there.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const lineOf = (text, name) => new RegExp(`^${name}=.*$`, "m").exec(text)?.[0];

export function completeDevVars(file, databaseUrl, example = ".dev.vars.example") {
  const wanted = readFileSync(example, "utf8");
  const names = [...wanted.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]);
  const current = existsSync(file) ? readFileSync(file, "utf8") : "# Local only. Never committed.\n";
  const missing = names.filter((name) => lineOf(current, name) === undefined);
  if (missing.length === 0) return missing;
  const made = { DATABASE_URL: () => databaseUrl, ROOM_TICKET_SECRET: () => randomBytes(32).toString("base64url") };
  const added = missing.map((name) => (name in made ? `${name}="${made[name]()}"` : lineOf(wanted, name)));
  writeFileSync(file, `${current.replace(/\n*$/, "\n")}${added.join("\n")}\n`, { mode: 0o600 });
  return missing;
}
