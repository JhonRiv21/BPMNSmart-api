// What the platform probe creates on Cloudflare, and how it goes away. Everything is found by its exact name when it is
// time to delete it, so nothing depends on having understood what wrangler printed when it was created.
import { rmSync, writeFileSync } from "node:fs";
import { PROBE } from "./platform.mjs";

const NAMED = new RegExp(`(?:^|[\\s│|])${PROBE}(?:[\\s│|]|$)`);
const NOT_THERE = /\b10007\b|\b10090\b|does not exist|not found/i;
// The reason wrangler gives, which takes a few lines, without the id of the account.
export function firstError(text) {
  const lines = text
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

// wrangler(...args) → { ok, text }, one command at a time.
export function createDeployment({ wrangler, config, configFile, values, secretsFile, databaseUrl, say }) {
  const tried = { hyperdrive: false, worker: false };
  let running = Promise.resolve();
  let closing = false;
  let cleaning;
  let done = false;
  const send = (...args) => (running = wrangler(...args, "-c", configFile));

  // The ids of ours, or null when it could not be known.
  async function hyperdrives() {
    const { ok, text } = await send("hyperdrive", "list");
    if (!ok) return null;
    return text
      .split("\n")
      .filter((line) => NAMED.test(line))
      .map((line) => /\b[0-9a-f]{32}\b/.exec(line)?.[0]);
  }
  async function deleteHyperdrives() {
    for (const id of (await hyperdrives()) ?? []) if (id) await send("hyperdrive", "delete", id);
    return (await hyperdrives())?.length === 0;
  }
  const mayGoOn = () => {
    if (closing) throw new Error("interrupted");
  };

  // Without it, the other route can still be measured.
  async function createHyperdrive() {
    const before = await send("hyperdrive", "list");
    if (!before.ok) {
      say(`ERROR hyperdrive: not tried, its configurations cannot be read: ${firstError(before.text)}`);
      return undefined;
    }
    mayGoOn();
    tried.hyperdrive = true;
    // What an interrupted run may have left.
    if (!(await deleteHyperdrives()))
      throw new Error("there is an older Hyperdrive configuration that cannot be deleted");
    mayGoOn();
    const made = await send("hyperdrive", "create", PROBE, "--connection-string", databaseUrl, "--caching-disabled");
    mayGoOn();
    if (!made.ok) {
      say(`ERROR hyperdrive: it could not be created: ${firstError(made.text)}`);
      return undefined;
    }
    const id = (await hyperdrives())?.[0];
    if (!id) say("ERROR hyperdrive: it was created and its id cannot be read");
    return id;
  }

  async function deploy() {
    // Every command is given this file: without it, they would read the one of the API.
    writeFileSync(configFile, JSON.stringify(config));
    mayGoOn();
    const id = await createHyperdrive();
    writeFileSync(configFile, JSON.stringify(id ? { ...config, hyperdrive: [{ binding: "HYPERDRIVE", id }] } : config));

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
  const HYPERDRIVE = `the Hyperdrive configuration ${PROBE} (npx wrangler hyperdrive list, and delete it by its id)`;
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

  return { deploy, cleanUp, mayRemain };
}
