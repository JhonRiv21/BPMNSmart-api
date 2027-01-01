// What the platform probe creates on Cloudflare, and how it goes away. Everything is found by its exact name when it is
// time to delete it, so nothing depends on having understood what wrangler printed when it was created.
import { rmSync, writeFileSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";
import { PROBE } from "./platform.mjs";

// The same for every origin, so that they compare. The pooler of a free project gives 15 connections in session mode, and
// Hyperdrive opens some 20 unless told otherwise.
const ORIGIN_CONNECTIONS = "10";
const NAMED = new RegExp(`(?:^|[\\s│|])(${PROBE}-(?:session|direct|transaction))(?:[\\s│|]|$)`);
const NOT_THERE = /\b10007\b|\b10090\b|does not exist|not found/i;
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

  // Ours, as { name, id }, or null when it could not be known.
  async function hyperdrives() {
    const { ok, text } = await send("hyperdrive", "list");
    if (!ok) return null;
    return text.split("\n").flatMap((line) => {
      const name = NAMED.exec(line)?.[1];
      return name ? [{ name, id: /\b[0-9a-f]{32}\b/.exec(line)?.[0] }] : [];
    });
  }
  async function deleteHyperdrives(only) {
    const wanted = async () => (await hyperdrives())?.filter(({ name }) => !only || name === `${PROBE}-${only}`);
    for (const { id } of (await wanted()) ?? []) if (id) await send("hyperdrive", "delete", id);
    return (await wanted())?.length === 0;
  }
  const mayGoOn = () => {
    if (closing) throw new Error("interrupted");
  };

  // The ones that could be created, as bindings. What fails is said, and the rest is still measured.
  async function createHyperdrives() {
    const before = await send("hyperdrive", "list");
    if (!before.ok) {
      say(`ERROR hyperdrive: not tried, its configurations cannot be read: ${firstError(before.text)}`);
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
      if (!made.ok) {
        refused[origin] = firstError(made.text);
        say(`ERROR hyperdrive ${origin}: it could not be created: ${refused[origin]}`);
      }
    }
    mayGoOn();
    return ((await hyperdrives()) ?? []).flatMap(({ name, id }) => {
      const origin = name.slice(PROBE.length + 1);
      if (!id) say(`ERROR hyperdrive ${origin}: it was created and its id cannot be read`);
      return id ? [{ binding: `HYPERDRIVE_${origin.toUpperCase()}`, id }] : [];
    });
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

  // Asked twice, it is done once and both wait for it. What is still there is named.
  const cleanUp = () =>
    (cleaning ??= (async () => {
      closing = true;
      // The command on its way may still create something.
      await running;
      rmSync(secretsFile, { force: true });
      const left = [];
      if (tried.worker) {
        const { ok, text } = await send("delete", PROBE, "--force");
        if (!ok && !NOT_THERE.test(text)) left.push(WORKER);
      }
      if (tried.hyperdrive && !(await deleteHyperdrives())) left.push(HYPERDRIVE);
      done = true;
      return left;
    })());

  return { deploy, cleanUp, mayRemain, refused, deleteOrigin: deleteHyperdrives };
}
