// What the platform probe creates on Cloudflare, and how it goes away. Everything is found by its exact name when it is
// time to delete it, so nothing depends on having understood what wrangler printed when it was created.
import { rmSync, writeFileSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";
import { PROBE } from "./platform.mjs";

// The same for every origin, so that they compare. The pooler of a free project gives 15 connections in session mode, and
// Hyperdrive opens some 20 unless told otherwise.
const ORIGIN_CONNECTIONS = "10";
const OURS = ["session", "direct", "transaction"].map((origin) => `${PROBE}-${origin}`);
const NO_WORKER = /\[code: (?:10007|10090)\]/;
const ID = /^[0-9a-f]{32}$/;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// What `wrangler hyperdrive list` prints, which has no JSON: { id, name } of each row, or null if it is not the table we
// know. An answer that cannot be read must never pass for an empty one.
export function configurationsIn(text) {
  const clean = stripVTControlCharacters(text);
  const rows = clean
    .split("\n")
    .filter((line) => line.startsWith("│"))
    .map((line) => line.split("│").map((cell) => cell.trim()));
  const [header, ...rest] = rows;
  if (!header) return /Listing Hyperdrive configs/.test(clean) && !/[0-9a-f]{32}/.test(clean) ? [] : null;
  const [id, name] = [header.indexOf("id"), header.indexOf("name")];
  if (id === -1 || name === -1) return null;
  const found = rest.map((cells) => ({ id: cells[id] ?? "", name: cells[name] ?? "" }));
  return found.length > 0 && found.every((c) => ID.test(c.id) && c.name && !c.name.includes("…")) ? found : null;
}

// The reason wrangler gives, which takes a few lines, without the id of the account.
export function firstError(text) {
  const lines = stripVTControlCharacters(text)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const start = lines.findIndex((line) => /error|✘/i.test(line));
  if (start === -1) return "no reason given";
  return lines
    .slice(start, start + 4)
    .join(" ")
    .replace(/\b[0-9a-f]{32}\b/g, "[id]")
    .slice(0, 400);
}

// wrangler(...args) → { ok, text }, one command at a time. origins: { session, direct, transaction } → address.
export function createDeployment({ wrangler, config, configFile, values, secretsFile, origins, say }) {
  const tried = { hyperdrive: false, worker: false };
  let running = Promise.resolve();
  let closing = false;
  let cleaning;
  let done = false;
  const refused = {};
  const send = (...args) => (running = wrangler(...args, "-c", configFile));

  // Created, and not in the list afterwards.
  const unseen = new Set();

  // Ours, or null when it could not be known.
  async function hyperdrives() {
    const { ok, text } = await send("hyperdrive", "list");
    const found = ok ? configurationsIn(text) : null;
    return found?.filter(({ name }) => OURS.includes(name)) ?? null;
  }
  // true when they are gone, false when they are still there, null when it could not be checked.
  async function deleteHyperdrives(only) {
    const isWanted = (name) => !only || name === `${PROBE}-${only}`;
    const wanted = async () => (await hyperdrives())?.filter(({ name }) => isWanted(name));
    for (const { id, name } of (await wanted()) ?? []) {
      unseen.delete(name);
      await send("hyperdrive", "delete", id);
    }
    const left = await wanted();
    if (!left || [...unseen].some(isWanted)) return null;
    return left.length === 0;
  }
  // Asked to Cloudflare after deleting, because the words of a failed deletion prove nothing. Same answers.
  async function workerIsGone() {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt > 0) await pause(1000);
      const { ok, text } = await send("deployments", "list", "--name", PROBE, "--json");
      if (!ok) return NO_WORKER.test(text) || null;
    }
    return false;
  }
  const mayGoOn = () => {
    if (closing) throw new Error("interrupted");
  };

  // The ones that could be created, as bindings. What fails is said, and the rest is still measured.
  async function createHyperdrives() {
    if (Object.keys(origins).length === 0) return [];
    const before = await send("hyperdrive", "list");
    if (!before.ok || !configurationsIn(before.text)) {
      const why = before.ok ? "its list is not the table we know" : firstError(before.text);
      say(`ERROR hyperdrive: not tried, its configurations cannot be read: ${why}`);
      return [];
    }
    mayGoOn();
    tried.hyperdrive = true;
    // What an interrupted run may have left.
    if (!(await deleteHyperdrives()))
      throw new Error("there is an older Hyperdrive configuration that cannot be deleted");
    for (const [origin, address] of Object.entries(origins)) {
      mayGoOn();
      const options = ["--caching-disabled", "--origin-connection-limit", ORIGIN_CONNECTIONS];
      const made = await send("hyperdrive", "create", `${PROBE}-${origin}`, "--connection-string", address, ...options);
      if (made.ok) unseen.add(`${PROBE}-${origin}`);
      else {
        refused[origin] = firstError(made.text);
        say(`ERROR hyperdrive ${origin}: it could not be created: ${refused[origin]}`);
      }
    }
    mayGoOn();
    const found = (await hyperdrives()) ?? [];
    for (const { name } of found) unseen.delete(name);
    for (const name of unseen) say(`ERROR hyperdrive: ${name} was created and is not in the list`);
    return found.map(({ name, id }) => ({
      binding: `HYPERDRIVE_${name.slice(PROBE.length + 1).toUpperCase()}`,
      id,
    }));
  }

  async function deploy() {
    // Every command is given this file: without it, they would read the one of the API.
    writeFileSync(configFile, JSON.stringify(config));
    mayGoOn();
    const hyperdrive = await createHyperdrives();
    writeFileSync(configFile, JSON.stringify({ ...config, hyperdrive }));

    writeFileSync(secretsFile, JSON.stringify(values), { mode: 0o600 });
    mayGoOn();
    tried.worker = true;
    const deployed = await send("deploy", "--secrets-file", secretsFile);
    rmSync(secretsFile, { force: true });
    mayGoOn();
    const address = /https:\/\/\S+\.workers\.dev/.exec(deployed.text)?.[0];
    if (!deployed.ok || !address) throw new Error(`the Worker was not deployed: ${firstError(deployed.text)}`);
    return address;
  }

  const WORKER = `the Worker ${PROBE} (npx wrangler delete ${PROBE})`;
  const HYPERDRIVE = `the Hyperdrive configurations ${PROBE}-* (npx wrangler hyperdrive list, and delete them by their id)`;
  const mayRemain = () => (done ? [] : [...(tried.worker ? [WORKER] : []), ...(tried.hyperdrive ? [HYPERDRIVE] : [])]);

  // Asked twice, it is done once and both wait for it. What is still there, or cannot be told, is named.
  const cleanUp = () =>
    (cleaning ??= (async () => {
      closing = true;
      // The command on its way may still create something.
      await running;
      rmSync(secretsFile, { force: true });
      const left = [];
      const note = (gone, what) => {
        if (gone !== true)
          left.push(`${gone === null ? "it could not be checked that this is gone" : "still there"}: ${what}`);
      };
      if (tried.worker) {
        await send("delete", PROBE, "--force");
        note(await workerIsGone(), WORKER);
      }
      if (tried.hyperdrive) note(await deleteHyperdrives(), HYPERDRIVE);
      done = true;
      return left;
    })());

  return { deploy, cleanUp, mayRemain, refused, deleteOrigin: deleteHyperdrives };
}
