import { execFileSync, spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tempRepo } from "../temp-repo.ts";

// Real volumes, of a stack made up for the occasion. The one of development is never named.
const project = `bpmnsmart-api-wipe-${process.pid}`;
const volume = `supabase_db_${project}`;
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", stdio: "pipe" });
const create = () => docker("volume", "create", "--label", `com.supabase.cli.project=${project}`, volume);
const exists = () => docker("volume", "ls", "-q", "--filter", `name=${volume}`).trim() === volume;

describe("dev:down -- --wipe", () => {
  let repo: ReturnType<typeof tempRepo>;
  const node = (stack: string, ...args: string[]) =>
    spawnSync("node", args, { cwd: repo.dir, encoding: "utf8", env: { ...process.env, BPMNSMART_STACK: stack } });
  const wipe = () => node(project, "scripts/dev-down.mjs", "--wipe");
  // What dev:up does around the start of the database.
  const up = () => {
    repo.write(
      "up.mjs",
      `import { execFileSync } from "node:child_process";
       import { DEV } from "./scripts/lib/stack.mjs";
       import { noteNewVolumes, volumesOf } from "./scripts/lib/volumes.mjs";
       const before = volumesOf(DEV);
       execFileSync("docker", ["volume", "create", "--label", "com.supabase.cli.project=${project}", "${volume}"]);
       noteNewVolumes(DEV, before);`,
    );
    expect(node(project, "up.mjs").stderr).toBe("");
  };

  beforeEach(() => {
    repo = tempRepo(["scripts", "supabase/config.toml", "supabase/migrations", "package.json"]);
  });
  afterEach(() => {
    if (exists()) docker("volume", "rm", volume);
    repo.remove();
  });

  it("deletes the data this copy created", () => {
    up();
    expect(exists()).toBe(true);
    const { status, stdout } = wipe();
    expect(status, stdout).toBe(0);
    expect(exists()).toBe(false);
  });

  it("refuses to delete the data another copy created, even after working on it", () => {
    create();
    up();
    const { status, stdout } = wipe();
    expect(status).toBe(1);
    expect(stdout).toMatch(new RegExp(`^ERROR dev:down: ${volume} was not created by this copy`));
    expect(exists()).toBe(true);
    expect(node(project, "scripts/dev-down.mjs").status).toBe(0);
    expect(exists()).toBe(true);
  });

  it("does not take the note of another folder as its own", () => {
    create();
    const createdAt = docker("volume", "inspect", "-f", "{{.CreatedAt}}", volume).trim();
    repo.write("logs/dev/volumes.json", JSON.stringify({ folder: "/another", volumes: [`${volume} ${createdAt}`] }));
    expect(wipe().status).toBe(1);
    expect(exists()).toBe(true);
  });

  it.each(["another-project", "bpmnsmart-api; ls", "bpmnsmart-api-", "BPMNSMART-API"])(
    "refuses %j as the name of the stack",
    (name) => {
      const { status, stdout } = node(name, "scripts/dev-down.mjs");
      expect(status).toBe(1);
      expect(stdout).toContain("ERROR BPMNSMART_STACK");
    },
  );
});
