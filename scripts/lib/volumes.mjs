// Whose is the data of a local stack. Docker does not say which copy of the repo created a volume, so each copy notes
// the ones it saw being born. The note carries the folder: a copy made with its logs/ does not inherit them.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const NOTE = "logs/dev/volumes.json";
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

// The volumes of a stack, each as "name created-at": one deleted and made again by someone else is another.
export function volumesOf(stack) {
  const names = docker("volume", "ls", "-q", "--filter", `label=com.supabase.cli.project=${stack.project}`)
    .split("\n")
    .filter(Boolean);
  return names.map((name) => docker("volume", "inspect", "-f", "{{.Name}} {{.CreatedAt}}", name).trim());
}

function noted() {
  if (!existsSync(NOTE)) return [];
  const { folder, volumes } = JSON.parse(readFileSync(NOTE, "utf8"));
  return folder === process.cwd() ? volumes : [];
}

export function noteNewVolumes(stack, before) {
  const born = volumesOf(stack).filter((volume) => !before.includes(volume));
  if (born.length === 0) return;
  mkdirSync(path.dirname(NOTE), { recursive: true });
  writeFileSync(NOTE, `${JSON.stringify({ folder: process.cwd(), volumes: [...noted(), ...born] }, null, 2)}\n`);
}

export const foreignVolumes = (stack) => {
  const own = noted();
  return volumesOf(stack)
    .filter((volume) => !own.includes(volume))
    .map((volume) => volume.split(" ")[0]);
};
