import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { git } from "../temp-repo.ts";
import { hookRepo } from "./hook-repo.ts";

describe("pre-commit", () => {
  let repo: ReturnType<typeof hookRepo>;
  const commit = (files: Record<string, string>) => repo.commit(files);
  beforeAll(() => {
    repo = hookRepo();
  });
  beforeEach(() => {
    git(repo.dir, "reset", "-q", "--hard");
  });
  afterAll(() => repo.remove());

  it.each([".env", ".dev.vars", ".dev.vars.production", ".env.platform"])(
    "stops %s even when it is forced in",
    (file) => {
      const { status, all } = commit({ [file]: "A=1\n" });
      expect(status).not.toBe(0);
      expect(all).toContain(`${file} is an environment file`);
    },
  );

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
    const { status, all } = commit({
      "ugly.ts": "export const   a = {b:1,c:'two'}\n",
      ".dev.vars.example": 'A="x"\n',
      ".env.platform.example": 'A=""\n',
    });
    expect(status, all).toBe(0);
    expect(git(repo.dir, "show", "HEAD:ugly.ts").out).toBe('export const a = { b: 1, c: "two" };\n');
    expect(git(repo.dir, "status", "--porcelain").out).toBe("");
  });
});
