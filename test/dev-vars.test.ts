import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { run, tempRepo } from "./temp-repo.ts";

let repo: ReturnType<typeof tempRepo>;
beforeEach(() => {
  repo = tempRepo(["scripts/lib/dev-vars.mjs", ".dev.vars.example"]);
  repo.write(
    "run.mjs",
    'import { completeDevVars } from "./scripts/lib/dev-vars.mjs";\nconsole.log(completeDevVars(".dev.vars", { DATABASE_URL: "postgres://local" }).join());\n',
  );
});
afterEach(() => repo.remove());
const complete = () => run(repo.dir, "node", ["run.mjs"]).out.trim();
const file = () => readFileSync(path.join(repo.dir, ".dev.vars"), "utf8");

it("dev:up writes .dev.vars with the address of the local database and the origins of the web", () => {
  expect(complete()).toBe("DATABASE_URL,PREPARED_STATEMENTS,AUTH_ISSUER,AUTH_AUDIENCE,ROOM_TICKET_SECRET,WEB_ORIGINS");
  expect(file()).toContain('DATABASE_URL="postgres://local"');
  expect(file()).toContain('WEB_ORIGINS="http://127.0.0.1:4910,http://127.0.0.1:4911"');
  expect(complete()).toBe("");
  const secret = () => /^ROOM_TICKET_SECRET="([\w-]{43})"$/m.exec(file())?.[1];
  const first = secret();
  expect(first).toBeDefined();
  repo.write(".dev.vars", "");
  complete();
  expect(secret()).not.toBe(first);
});

it("dev:up keeps what a person wrote there", () => {
  repo.write(".dev.vars", 'DATABASE_URL="mine"\nEXTRA="also mine"');
  expect(complete()).toBe("PREPARED_STATEMENTS,AUTH_ISSUER,AUTH_AUDIENCE,ROOM_TICKET_SECRET,WEB_ORIGINS");
  expect(file()).toMatch(/^DATABASE_URL="mine"\nEXTRA="also mine"\nPREPARED_STATEMENTS="true"\n/);
});
