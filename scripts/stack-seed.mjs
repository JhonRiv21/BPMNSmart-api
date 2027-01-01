#!/usr/bin/env node
// npm run stack:seed -- --name <name> --owner <id of the person> --diagrams <how many>
// Diagrams without content for somebody, straight into the database of a stack of stack:up. The id is the `user.id`
// that Supabase gives on signing up, which is the `sub` of the session.
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import postgres from "postgres";
import { fail, namedStack } from "./lib/named-stack.mjs";
import { addresses } from "./lib/stack.mjs";

const text = { type: "string" };
const { values } = parseArgs({ options: { name: text, owner: text, diagrams: text } });
const stack = namedStack("stack:seed", values.name);
const [owner, count] = [values.owner ?? "", Number(values.diagrams)];
if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(owner)) fail("stack:seed: --owner must be a UUID");
if (!Number.isInteger(count) || count < 1 || count > 1000) fail("stack:seed: --diagrams must be from 1 to 1000");
if (!existsSync(stack.addresses)) fail(`stack:seed: ${stack.project} is not up`);

const sql = postgres(addresses(stack).databaseUrl, { max: 1 });
try {
  // A second between each, so that the order of the list is always the same.
  await sql`
    insert into bpmnsmart.diagrams (id, owner_id, title, created_at, updated_at)
    select gen_random_uuid(), ${owner}::uuid, 'Diagram ' || n, moment, moment
    from generate_series(1, ${count}::int) n, lateral (select now() - n * interval '1 second' as moment) m`;
} catch (error) {
  fail(`stack:seed: ${error.message}`);
} finally {
  await sql.end();
}
console.log(`ok    ${count} diagrams for ${owner}`);
