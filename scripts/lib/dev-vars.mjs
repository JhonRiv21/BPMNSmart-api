// Completes .dev.vars from its example: adds what is missing and never changes or prints a value that is there.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const lineOf = (text, name) => new RegExp(`^${name}=.*$`, "m").exec(text)?.[0];

// values: the ones that are only known now. The rest are those of the example.
export function completeDevVars(file, values, example = ".dev.vars.example") {
  const wanted = readFileSync(example, "utf8");
  const names = [...wanted.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]);
  const current = existsSync(file) ? readFileSync(file, "utf8") : "# Local only. Never committed.\n";
  const missing = names.filter((name) => lineOf(current, name) === undefined);
  if (missing.length === 0) return missing;
  // Nobody has to choose this one: each place makes up its own.
  const made = { ROOM_TICKET_SECRET: randomBytes(32).toString("base64url"), ...values };
  const added = missing.map((name) => (name in made ? `${name}="${made[name]}"` : lineOf(wanted, name)));
  writeFileSync(file, `${current.replace(/\n*$/, "\n")}${added.join("\n")}\n`, { mode: 0o600 });
  return missing;
}
