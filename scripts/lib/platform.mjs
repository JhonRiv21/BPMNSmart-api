// The parts of the platform probe that decide what may be shown. Kept apart to be tested without an account.

export const PROBE = "bpmnsmart-api-probe";
const POOLER_HOST = /\.pooler\.supabase\.com$/;

// From the one address the owner pastes: the two modes of the pooler and the address of the Data API. It says what is
// wrong without repeating any of it.
export function readPlatform(variables) {
  const given = variables.SUPABASE_POOLER_URL?.trim();
  if (!given) throw new Error("SUPABASE_POOLER_URL is empty in .env.platform");
  if (!URL.canParse(given))
    throw new Error("SUPABASE_POOLER_URL is not an address; a password with symbols goes percent-encoded");
  const url = new URL(given);
  const ref = /^postgres\.([a-z0-9]+)$/.exec(decodeURIComponent(url.username))?.[1];
  if (!/^postgres(?:ql)?:$/.test(url.protocol) || !POOLER_HOST.test(url.hostname) || !ref)
    throw new Error("SUPABASE_POOLER_URL is not the one of the shared pooler: copy the one called Session pooler");
  if (!url.password || /\[|YOUR-PASSWORD/i.test(decodeURIComponent(url.password)))
    throw new Error("SUPABASE_POOLER_URL still has no password in its place");
  const onPort = (port) => {
    const copy = new URL(url);
    copy.port = port;
    copy.search = "?sslmode=require";
    return copy.href;
  };
  return {
    sessionUrl: onPort("5432"),
    transactionUrl: onPort("6543"),
    dataApiUrl: `https://${ref}.supabase.co`,
    secretKey: variables.SUPABASE_SECRET_KEY?.trim() || undefined,
  };
}

// Everything that must not reach a screen, a log or the report: the addresses whole and in parts, as they are and
// decoded.
export function secretsOf({ sessionUrl, transactionUrl, dataApiUrl, secretKey }, others = []) {
  const parts = [sessionUrl, transactionUrl].flatMap((address) => {
    const url = new URL(address);
    return [address, url.password, decodeURIComponent(url.password), url.username, url.hostname];
  });
  const ref = new URL(dataApiUrl).hostname.split(".")[0];
  return [...new Set([...parts, dataApiUrl, ref, secretKey, ...others].filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
}

export const redact = (text, secrets) => secrets.reduce((clean, secret) => clean.replaceAll(secret, "[hidden]"), text);

export const median = (numbers) => {
  const sorted = [...numbers].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length === 0 ? null : sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

// One line of a table per group of calls: { name, calls: [{ status, databaseMs, cpuMs, error }] }.
export function lineOf({ name, calls }) {
  const pick = (key) => calls.map((call) => call[key]).filter((value) => typeof value === "number");
  const show = (numbers) => (numbers.length === 0 ? "—" : `${round(median(numbers))} / ${round(Math.max(...numbers))}`);
  const failed = calls.filter((call) => call.status < 200 || call.status >= 300);
  const why = [...new Set(failed.map((call) => call.error ?? `HTTP ${call.status}`))].join(", ");
  return `| ${name} | ${calls.length - failed.length} of ${calls.length}${why ? ` (${why})` : ""} | ${show(pick("databaseMs"))} | ${show(pick("cpuMs"))} |`;
}
const round = (number) => Math.round(number * 10) / 10;

// The log of Cloudflare as wrangler prints it: JSON objects, on one line or over several, among lines of its own.
export function eventReader(onEvent) {
  let pending = "";
  let event = "";
  return (chunk) => {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop();
    for (const line of lines) {
      if (line.startsWith("{")) event = "";
      event += `${line}\n`;
      if (!line.startsWith("}") && !(line.startsWith("{") && line.trimEnd().endsWith("}"))) continue;
      try {
        onEvent(JSON.parse(event));
      } catch {
        // Something the tool says on its own.
      }
      event = "";
    }
  };
}
