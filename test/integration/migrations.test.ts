import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { query } from "./stack.ts";

describe("migrations", () => {
  it("every file of the repo ran on the empty database", async () => {
    const files = readdirSync("supabase/migrations").map((f) => f.split("_")[0]);
    const rows = await query<{ version: string }>(
      "select version from supabase_migrations.schema_migrations order by 1",
    );
    expect(rows.map((r) => r.version)).toEqual(files.sort());
  });

  it("a diagram is born with its id and its date", async () => {
    const [row] = await query<{ id: string; created_at: Date }>(
      "insert into public.diagrams (title) values ('Purchase') returning id, created_at",
    );
    expect(row?.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(row?.created_at).toBeInstanceOf(Date);
  });

  it("no table of the public schema can be read around the API", async () => {
    const open = await query(
      "select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity",
    );
    expect(open).toEqual([]);
  });
});
