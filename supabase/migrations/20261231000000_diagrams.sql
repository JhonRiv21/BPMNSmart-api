create table public.diagrams (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  created_at timestamptz not null default now()
);

-- Only the API reads this table. Supabase exposes the public schema over HTTP, so without row security anyone
-- holding the publishable key could read it. With no policies, that door stays shut.
alter table public.diagrams enable row level security;
