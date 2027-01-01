// The stacks of stack:up, for whoever needs the real API to test against: as many as names, each with its containers,
// its ports, its folder under logs/ and its own storage for the rooms. None touches the one of development.
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { stopApi } from "./dev-process.mjs";
import { stopDatabase, writeStack } from "./stack.mjs";

export const fail = (message) => {
  console.error(`ERROR ${message}`);
  process.exit(1);
};

export function namedStack(command, name = "") {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 20)
    fail(`${command}: --name must be lower case letters, digits and single hyphens, 20 at most`);
  const folder = `stacks/${name}`;
  const dir = `logs/${folder}`;
  return {
    project: `bpmnsmart-api-stack-${name}`,
    // For the logs of each step, which go under logs/.
    folder,
    dir,
    workdir: `${dir}/stack`,
    pid: `${dir}/api.pid`,
    log: `${dir}/api.log`,
    config: `${dir}/wrangler.jsonc`,
    vars: `${dir}/.dev.vars`,
    addresses: `${dir}/stack.json`,
  };
}

// Everything of a stack but its logs, which say what went wrong with it. The caller has seen that it is ours.
export async function removeStack(stack) {
  await stopApi(stack.pid);
  writeStack(stack);
  const result = await stopDatabase(stack.folder, stack, { wipe: true });
  if (!result.ok) return result;
  for (const entry of readdirSync(stack.dir))
    if (!entry.endsWith(".log")) rmSync(path.join(stack.dir, entry), { recursive: true, force: true });
  return result;
}

// The configuration of the Worker, in the folder of the stack: wrangler looks for .dev.vars and keeps the storage of the
// rooms next to it.
export function configOf() {
  const text = readFileSync("wrangler.jsonc", "utf8");
  const main = /"main": "([^"]+)"/.exec(text)?.[1];
  if (!main || !existsSync(main)) throw new Error("wrangler.jsonc does not say where the Worker starts");
  return text.replace(`"main": "${main}"`, `"main": ${JSON.stringify(path.resolve(main))}`);
}
