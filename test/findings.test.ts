import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { git, run, tempRepo } from "./temp-repo.ts";

// One mistake per rule, in the place where it would show up. The finer cases are the examples of each rule, which the
// script tries on itself before looking at the repo.
const MISTAKES: Array<[id: string, file: string, text: string]> = [
  [
    "F-001",
    "src/modules/diagrams/infrastructure/repo.ts",
    'export const q = "select id from diagrams where id = " + id;\n',
  ],
  [
    "F-002",
    "src/modules/diagrams/http/routes.ts",
    "export const f = (c, error) => c.json({ error: error.message }, 500);\n",
  ],
  ["F-003", "src/modules/diagrams/application/save.ts", 'logger.info("diagram_saved", { title: diagram.title });\n'],
  ["F-004", "src/rooms/room.ts", 'console.log("someone came in");\n'],
  [
    "F-005",
    "src/modules/versions/infrastructure/repo.ts",
    "export const q = sql`select id from public.diagrams where owner_id = ${id}`;\n",
  ],
  [
    "F-007",
    "src/modules/diagrams/infrastructure/repo.ts",
    "export const q = sql`select id from bpmnsmart.diagrams where id = ${id}`;\n",
  ],
  ["F-008", "src/platform/http/app.ts", "export const f = (env, id) => env.ROOMS.get(id);\n"],
  ["F-009", "src/rooms/diagram-room.ts", 'this.ctx.storage.kv.put("whole", bytes);\n'],
  ["F-006", "src/rooms/test/room.test.ts", `it.${"skip"}("relays", () => {});\n`],
];
const CORRECT: Array<[file: string, text: string]> = [
  [
    "src/modules/diagrams/infrastructure/repo.ts",
    "export const q = sql`select id from diagrams where owner_id = ${id}`;\n",
  ],
  ["src/modules/diagrams/http/routes.ts", 'export const f = (c) => c.json({ error: "internal_error" }, 500);\n'],
  ["src/modules/diagrams/application/save.ts", 'logger.info("diagram_saved", { diagramId: diagram.id });\n'],
  ["src/platform/logger/logger.ts", "export const write = (line) => console.log(line);\n"],
  ["src/rooms/test/room.test.ts", 'it("relays", () => {});\n'],
];

describe("rules of scripts/lint-findings.mjs", () => {
  let repo: ReturnType<typeof tempRepo>;
  const lint = () => run(repo.dir, "node", ["scripts/lint-findings.mjs"]);
  beforeAll(() => {
    repo = tempRepo(["scripts/lint-findings.mjs", "package.json"]);
  });
  afterAll(() => repo.remove());

  it("let correct code through", () => {
    for (const [file, text] of CORRECT) repo.write(file, text);
    const { status, all } = lint();
    expect(status, all).toBe(0);
  });

  it.each(MISTAKES)("%s stops its mistake in %s", (id, file, text) => {
    git(repo.dir, "clean", "-fdq", "src");
    for (const [f, t] of CORRECT) repo.write(f, t);
    repo.write(file, text);
    const { status, out } = lint();
    expect(status).toBe(1);
    expect(out.trim().split("\n")).toEqual([expect.stringMatching(new RegExp(`^ERROR ${file}:1 ${id} `))]);
  });

  it("F-006 sees a test skipped with brackets", () => {
    git(repo.dir, "clean", "-fdq", "src");
    repo.write("src/rooms/test/room.test.ts", `it["${"skip"}"]("relays", () => {});\n`);
    expect(lint().out).toMatch(/^ERROR src\/rooms\/test\/room\.test\.ts:1 F-006 /);
  });

  it("a new table without an owner is stopped", () => {
    git(repo.dir, "clean", "-fdq", "src");
    repo.write("supabase/migrations/1_x.sql", "create table public.share_links (id uuid);\n");
    const { status, out } = lint();
    expect(status).toBe(1);
    expect(out).toContain("the table share_links has no owner");
  });
});
