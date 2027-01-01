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
    changing(ROUTES, "The database answered", "The database spoke", () => {
      const { status, out } = check();
      expect(status).toBe(1);
      expect(out).toMatch(/^ERROR openapi: .*npm run openapi:generate/);
    });
  });

  it("does not let a route forget its session", () => {
    changing("src/modules/auth/http/me-routes.ts", "  ...privateRoute,\n", "", () => {
      expect(check().out).toContain("ERROR openapi: GET /me does not declare its session");
    });
  });

  it("does not let a public route go unlisted", () => {
    changing("src/api.ts", '["GET /health", ', "[", () => {
      expect(check().out).toContain("ERROR openapi: GET /health does not declare its session");
    });
  });

  it("does not keep a public route that is gone", () => {
    changing("src/api.ts", '["GET /health", ', '["GET /health", "GET /old", ', () => {
      expect(check().out).toContain("ERROR openapi: GET /old is in PUBLIC_ROUTES and does not exist");
    });
  });

  it("does not let a route be served without being declared", () => {
    changing("src/api.ts", "  return { app,", '  app.get("/hidden", (c) => c.text("x"));\n  return { app,', () => {
      expect(check().out).toContain("ERROR openapi: GET /hidden is served and is not in the contract");
    });
  });
});
