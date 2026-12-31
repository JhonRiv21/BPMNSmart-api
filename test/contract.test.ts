import { cpSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { run, tempRepo } from "./temp-repo.ts";

describe("contract of the API", () => {
  let repo: ReturnType<typeof tempRepo>;
  const check = () => run(repo.dir, "node", ["scripts/openapi.mjs", "check"]);
  const ROUTES = "src/modules/health/http/health-routes.ts";
  beforeAll(() => {
    repo = tempRepo(["scripts/openapi.mjs", "src", "docs/openapi", "package.json"]);
  });
  afterAll(() => repo.remove());

  const changing = (file: string, from: string, to: string, then: () => void) => {
    const target = path.join(repo.dir, file);
    cpSync(target, `${target}.bak`);
    const text = readFileSync(target, "utf8");
    expect(text).toContain(from);
    writeFileSync(target, text.replace(from, to));
    then();
    cpSync(`${target}.bak`, target);
  };

  it("matches the routes", () => {
    const { status, all } = check();
    expect(status, all).toBe(0);
  });

  it("stops matching when a route changes", () => {
    changing(ROUTES, 'path: "/health"', 'path: "/healthz"', () => {
      const { status, out } = check();
      expect(status).toBe(1);
      expect(out).toMatch(/^ERROR openapi: .*npm run openapi:generate/);
    });
  });

  it("does not let a route be served without being declared", () => {
    changing("src/api.ts", "  return { app,", '  app.get("/hidden", (c) => c.text("x"));\n  return { app,', () => {
      expect(check().out).toContain("ERROR openapi: GET /hidden is served and is not in the contract");
    });
  });
});
