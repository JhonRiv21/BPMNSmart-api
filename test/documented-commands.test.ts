import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { git, root } from "./temp-repo.ts";

// A document that cites a command that does not exist sends whoever reads it down a dead end.
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const scripts = Object.keys((JSON.parse(read("package.json")) as { scripts: object }).scripts);
const listed = (...patterns: string[]) =>
  git(root, "ls-files", "--cached", "--others", "--exclude-standard", ...patterns)
    .out.split("\n")
    .filter(Boolean);

const files = listed("*.md", ".github/*.yml", ".claude/hooks/*.mjs", ".githooks/*", "scripts/*.mjs");

describe("commands cited in documents, hooks and messages", () => {
  it("the main documents are among them", () => {
    expect(files).toEqual(expect.arrayContaining(["CLAUDE.md", "README.md", ".github/workflows/ci.yml"]));
  });

  it.each(files)("%s only cites commands that exist", (file) => {
    const cited = [...read(file).matchAll(/npm run ([a-z][a-z0-9:-]*)/g)].map((m) => m[1] ?? "");
    expect(cited.filter((command) => !scripts.includes(command))).toEqual([]);
  });

  it("CLAUDE.md points only at files that exist", () => {
    const cited = [...read("CLAUDE.md").matchAll(/`((?:src|docs|progress|scripts|test|supabase)\/[\w./-]+)`/g)].map(
      (m) => m[1] ?? "",
    );
    expect(cited.length).toBeGreaterThan(5);
    const known = listed();
    expect(cited.filter((c) => !known.some((f) => f === c || f.startsWith(c.replace(/\/?$/, "/"))))).toEqual([]);
  });
});
