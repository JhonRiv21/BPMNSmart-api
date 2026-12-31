// First import of every command: with another Node they fail later, and far from the reason.
import { readFileSync } from "node:fs";

const wanted = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).engines.node;
const [major, minor] = wanted.replace(">=", "").split(".").map(Number);
const [ownMajor, ownMinor] = process.versions.node.split(".").map(Number);
if (ownMajor < major || (ownMajor === major && ownMinor < minor)) {
  console.log(
    `ERROR this repo needs Node ${major} (${wanted}) and this is ${process.versions.node}: run \`fnm use\` or \`nvm use\` in this folder, which read .node-version, and then npm ci`,
  );
  process.exit(1);
}
