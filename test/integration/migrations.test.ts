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

  it("a diagram is born with its date", async () => {
    const [row] = await query<{ id: string; created_at: Date }>(
      "insert into bpmnsmart.diagrams (id, owner_id, title) values (gen_random_uuid(), gen_random_uuid(), 'Purchase') returning id, created_at",
    );
    expect(row?.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(row?.created_at).toBeInstanceOf(Date);
  });

  it("the tables of the API are out of the schemas that Supabase exposes, and shut even if they were not", async () => {
    const tables = await query<{ schema: string; secured: boolean; policies: number; readable: boolean }>(
      `select n.nspname as schema, c.relrowsecurity as secured,
         (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies,
         has_schema_privilege('anon', n.oid, 'usage') or has_schema_privilege('authenticated', n.oid, 'usage')
           or has_table_privilege('anon', c.oid, 'select, insert, update, delete')
           or has_table_privilege('authenticated', c.oid, 'select, insert, update, delete') as readable
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where c.relkind in ('r', 'p', 'v', 'm') and n.nspname in ('public', 'graphql_public', 'bpmnsmart')`,
    );
    expect(tables.length).toBeGreaterThan(0);
    for (const table of tables)
      expect(table).toEqual({ schema: "bpmnsmart", secured: true, policies: 0, readable: false });
  });
});
