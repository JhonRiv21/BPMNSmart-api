-- The tables live in a schema of their own that the Data API of Supabase does not expose. If someone exposed it by
-- mistake, the roles of the browser have no permission on it, and row security without policies lets nothing through.
drop table public.diagrams;

create schema bpmnsmart;
revoke all on schema bpmnsmart from public, anon, authenticated;
alter default privileges in schema bpmnsmart revoke all on tables from public, anon, authenticated;

create table bpmnsmart.diagrams (
  id uuid primary key,
  -- The `sub` of the session. There is no table of people: the API knows nothing else about them.
  owner_id uuid not null,
  title text not null check (char_length(title) between 1 and 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index diagrams_of_owner on bpmnsmart.diagrams (owner_id, updated_at desc, id);

-- Apart from the diagram so that listing never loads it, and so that the room can write it on its own.
create table bpmnsmart.diagram_contents (
  diagram_id uuid primary key references bpmnsmart.diagrams (id) on delete cascade,
  content bytea not null check (octet_length(content) between 1 and 2097152)
);

alter table bpmnsmart.diagrams enable row level security;
alter table bpmnsmart.diagram_contents enable row level security;
revoke all on all tables in schema bpmnsmart from public, anon, authenticated;
