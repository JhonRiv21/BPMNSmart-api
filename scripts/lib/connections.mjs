// How many connections to the database are open under our user, as Postgres tells it. The probe looks before, and after
// deleting each configuration, to know when what it opened is really gone.
import postgres from "postgres";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function connectionsOf(address) {
  // Supabase signs its certificate itself and publishes it only in the dashboard: this is encrypted and not checked.
  const sql = postgres(address, {
    max: 1,
    prepare: false,
    connect_timeout: 15,
    onnotice: () => undefined,
    ssl: { rejectUnauthorized: false },
  });
  try {
    const rows = await sql`
      select coalesce(nullif(split_part(application_name, ' ', 1), ''), 'unnamed') as name, count(*)::int as total
      from pg_stat_activity where usename = current_user and pid <> pg_backend_pid() group by 1 order by 1`;
    // Ours and everyone else's, out of the places an ordinary user can take.
    const [all] = await sql`
      select (select count(*)::int from pg_stat_activity where backend_type = 'client backend' and pid <> pg_backend_pid()) as taken,
        current_setting('max_connections')::int - current_setting('superuser_reserved_connections')::int
          - coalesce(current_setting('reserved_connections', true)::int, 0) as places`;
    return {
      total: rows.reduce((sum, { total }) => sum + total, 0),
      all,
      by: rows.map((r) => `${r.name} ${r.total}`).join(", "),
    };
  } catch (error) {
    return { total: null, by: `could not be told: ${error.code ?? error.constructor.name}` };
  } finally {
    await sql.end({ timeout: 2 });
  }
}

// Whether an earlier run still holds some: counting them as what there was before would spoil every later comparison.
export const areOurs = (by) => /\bpostgres\.js\b|\bSupavisor (?:[2-9]|\d{2,})/.test(by);

// Seconds until there are as few as before, or null if that did not happen in time.
export async function waitForRelease(look, before, { limitMs = 25 * 60_000, everyMs = 10_000 } = {}) {
  const started = Date.now();
  const first = await look();
  let now = first;
  while (now.total === null || now.total > before) {
    if (Date.now() - started > limitMs) return { from: first.total, to: now.total, seconds: null };
    await pause(everyMs);
    now = await look();
  }
  return { from: first.total, to: now.total, seconds: Math.round((Date.now() - started) / 1000) };
}
