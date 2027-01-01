import { ValueRefusedError, type Database } from "../../../platform/db/database.ts";
import type { Diagram } from "../domain/diagram.ts";
import type { DiagramContents } from "../ports/diagram-contents.ts";
import type { DiagramRepository } from "../ports/diagram-repository.ts";

interface Row {
  id: string;
  title: string;
  created_at: Date;
  updated_at: Date;
}

const toDiagram = (row: Row): Diagram => ({
  id: row.id,
  title: row.title,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});
const first = (rows: Row[]) => (rows[0] ? toDiagram(rows[0]) : undefined);

// Every query names the owner. What is someone else's does not come back, instead of coming back to be discarded.
export const createPostgresDiagrams = (database: Database): DiagramRepository => ({
  create: (ownerId, { id, title }, limit) =>
    database.transaction(async (sql) => {
      // One creation at a time per person: two at once would both count 199.
      await sql`select pg_advisory_xact_lock(hashtextextended(${ownerId}, 0))`;
      const existing = first(
        await sql<Row>`
        select id, title, created_at, updated_at from bpmnsmart.diagrams where id = ${id} and owner_id = ${ownerId}`,
      );
      if (existing) return { outcome: "existing", diagram: existing };
      const [count] = await sql<{ total: number }>`
        select count(*)::int as total from bpmnsmart.diagrams where owner_id = ${ownerId}`;
      if (count === undefined || count.total >= limit) return { outcome: "limit_reached" };
      const created = first(
        await sql<Row>`
        insert into bpmnsmart.diagrams (id, owner_id, title) values (${id}, ${ownerId}, ${title})
        on conflict (id) do nothing
        returning id, title, created_at, updated_at`,
      );
      return created ? { outcome: "created", diagram: created } : { outcome: "taken" };
    }),

  list: async (ownerId) => {
    const rows = await database.use(
      (sql) => sql<Row>`
        select id, title, created_at, updated_at from bpmnsmart.diagrams
        where owner_id = ${ownerId} order by updated_at desc, id`,
    );
    return rows.map(toDiagram);
  },

  find: async (ownerId, id) =>
    first(
      await database.use(
        (sql) => sql<Row>`
          select id, title, created_at, updated_at from bpmnsmart.diagrams
          where id = ${id} and owner_id = ${ownerId}`,
      ),
    ),

  rename: async (ownerId, id, title) =>
    first(
      await database.use(
        (sql) => sql<Row>`
          update bpmnsmart.diagrams set title = ${title}, updated_at = now()
          where id = ${id} and owner_id = ${ownerId}
          returning id, title, created_at, updated_at`,
      ),
    ),
});

// The same, for the content. Only the room of the diagram uses it.
export const createPostgresContents = (database: Database): DiagramContents => ({
  save: async ({ ownerId, diagramId }, content) => {
    const saved = database.use(
      (sql) => sql<{ updated_at: Date }>`
        with own as (
          update bpmnsmart.diagrams set updated_at = now()
          where id = ${diagramId} and owner_id = ${ownerId}
          returning id, updated_at
        ), saved as (
          insert into bpmnsmart.diagram_contents (diagram_id, content)
          select id, ${content} from own
          on conflict (diagram_id) do update set content = excluded.content
        )
        select updated_at from own`,
    );
    try {
      return (await saved)[0]?.updated_at;
    } catch (error) {
      if (error instanceof ValueRefusedError) return "refused";
      throw error;
    }
  },

  read: async ({ ownerId, diagramId }) => {
    const [row] = await database.use(
      (sql) => sql<{ content: Uint8Array | null }>`
        select c.content from bpmnsmart.diagrams d left join bpmnsmart.diagram_contents c on c.diagram_id = d.id
        where d.id = ${diagramId} and d.owner_id = ${ownerId}`,
    );
    // The driver gives a Buffer, which the storage of the room would not give back as it was.
    return row && (row.content ? new Uint8Array(row.content) : null);
  },

  remove: async ({ ownerId, diagramId }) => {
    const rows = await database.use(
      (sql) => sql<{ id: string }>`
        delete from bpmnsmart.diagrams where id = ${diagramId} and owner_id = ${ownerId} returning id`,
    );
    return rows.length > 0;
  },
});
