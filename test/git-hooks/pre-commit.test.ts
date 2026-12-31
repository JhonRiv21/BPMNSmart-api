import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { git, run, tempRepo } from "../temp-repo.ts";

describe("pre-commit", () => {
  let repo: ReturnType<typeof tempRepo>;
  const commit = (files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) repo.write(file, text);
    git(repo.dir, "add", "-f", ...Object.keys(files));
    return git(repo.dir, "commit", "-q", "-m", "try");
  };
  const head = () => git(repo.dir, "rev-parse", "HEAD").out;

  beforeAll(() => {
    repo = tempRepo([
      ".githooks/pre-commit",
      ".prettierrc.json",
      ".prettierignore",
      "eslint.config.js",
      "package.json",
      "scripts",
      "src",
      "docs/openapi",
      "progress/scenarios.json",
    ]);
    git(repo.dir, "add", ".");
    git(repo.dir, "commit", "-q", "-m", "base");
    git(repo.dir, "config", "core.hooksPath", ".githooks");
  });
  beforeEach(() => {
    git(repo.dir, "reset", "-q", "--hard");
  });
  afterAll(() => repo.remove());

  // Made of pieces, so that this file does not look like a secret itself.
  const key = Buffer.from(Array.from({ length: 30 }, (_, i) => (i * 37 + 11) % 251))
    .toString("base64")
    .replace(/[+/]/g, "a");
  const secret = `aws_access_key_id = ${["AKIA", "Q3ERTYUIOPASDFGH"].join("")}\naws_secret_access_key = ${key}\n`;

  it("stops a secret and does not repeat it", () => {
    const before = head();
    const { status, all } = commit({ "config.txt": secret });
    expect(status).not.toBe(0);
    expect(all).toMatch(/ERROR secrets: config\.txt:\d+ looks like a secret/);
    expect(all).not.toContain(key);
    expect(readFileSync(path.join(repo.dir, "logs/reports/trufflehog.json"), "utf8")).not.toContain(key);
    expect(head()).toBe(before);
  });

  // Invented, and put together here so that the repo never holds one whole.
  const jwt = (role: string) =>
    [
      { alg: "HS256", typ: "JWT" },
      { iss: "supabase", role },
    ]
      .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
      .concat("c2lnbmF0dXJlLWludmVudGVk")
      .join(".");
  const newKey = ["sb", "secret", "N7UND0UgjKTVK3Uodkm0Hg_xSvEMPvz"].join("_");

  it.each([
    ["the secret key", newKey],
    ["the old key of the service role", jwt("service_role")],
  ])("stops %s of Supabase, and the search of the gate finds it in the history", (_what, value) => {
    const { status, all } = commit({ "notes.md": `one\nkey: ${value}\n` });
    expect(status).not.toBe(0);
    expect(all).toContain("ERROR secrets: notes.md:2 looks like a secret (Supabase)");
    expect(all).not.toContain(value);

    const base = head().trim();
    git(repo.dir, "commit", "-q", "--no-verify", "-m", "leak");
    git(repo.dir, "rm", "-q", "notes.md");
    git(repo.dir, "commit", "-q", "--no-verify", "-m", "hide it");
    const { out } = run(repo.dir, "node", ["scripts/secrets.mjs", "repo"]);
    expect(out).toMatch(/ERROR secrets: commit \w+ in notes\.md looks like a secret \(Supabase\)/);
    git(repo.dir, "reset", "-q", "--hard", base);
  });

  it("lets through the keys of Supabase that are public", () => {
    const publishable = ["sb", "publishable", "N7UND0UgjKTVK3Uodkm0Hg_xSvEMPvz"].join("_");
    const { status, all } = commit({ "public.md": `${publishable}\n${jwt("anon")}\n` });
    expect(all).not.toContain("(Supabase)");
    expect(status, all).toBe(0);
  });

  it("the search of the gate finds one that is not committed yet", () => {
    repo.write("notes.txt", secret);
    const { status, out } = run(repo.dir, "node", ["scripts/secrets.mjs", "repo"]);
    expect(status).toBe(1);
    expect(out).toContain("ERROR secrets: notes.txt");
    git(repo.dir, "clean", "-fq", "notes.txt");
  });

  it.each([".env", ".dev.vars", ".dev.vars.production"])("stops %s even when it is forced in", (file) => {
    const { status, all } = commit({ [file]: "A=1\n" });
    expect(status).not.toBe(0);
    expect(all).toContain(`${file} is an environment file`);
  });

  it("stops a known mistake", () => {
    const { status, all } = commit({ "src/rooms/x.ts": 'console.log("x");\n' });
    expect(status).not.toBe(0);
    expect(all).toContain("ERROR src/rooms/x.ts:1 F-004");
  });

  it("stops a contract that is not the one of the routes", () => {
    const { status, all } = commit({ "docs/openapi/api.openapi.json": "{}\n" });
    expect(status).not.toBe(0);
    expect(all).toContain("npm run openapi:generate");
  });

  it("stops what ESLint cannot fix, and a file with half of its changes staged", () => {
    expect(commit({ "a.ts": "export const f = (x: any) => x;\n" }).all).toContain("no-explicit-any");
    git(repo.dir, "reset", "-q", "--hard");
    repo.write("b.ts", "export const b = 1;\n");
    git(repo.dir, "add", "b.ts");
    repo.write("b.ts", "export const b = 2;\n");
    expect(git(repo.dir, "commit", "-q", "-m", "half").all).toContain("b.ts is staged and also has unstaged changes");
  });

  it("formats what it lets through", () => {
    const { status, all } = commit({ "ugly.ts": "export const   a = {b:1,c:'two'}\n", ".dev.vars.example": 'A="x"\n' });
    expect(status, all).toBe(0);
    expect(git(repo.dir, "show", "HEAD:ugly.ts").out).toBe('export const a = { b: 1, c: "two" };\n');
    expect(git(repo.dir, "status", "--porcelain").out).toBe("");
  });
});
