import path from "node:path";
import { describe, expect, it } from "vitest";
import { root, run } from "./temp-repo.ts";

const cruise = (fixture: string) =>
  run(path.join(root, "test/arch-fixtures", fixture), path.join(root, "node_modules/.bin/depcruise"), [
    "src",
    "--config",
    path.join(root, ".dependency-cruiser.cjs"),
    "--output-type",
    "err",
  ]);

describe("boundaries between modules", () => {
  it("each forbidden import is reported where it is", () => {
    const { status, all } = cruise("bad");
    expect(status).not.toBe(0);
    const found = [...all.matchAll(/error ([\w-]+): (\S+)/g)].map((m) => `${m[1]} ${m[2]}`);
    expect([...new Set(found)].sort()).toEqual(
      [
        "application-only-through-ports src/modules/a/application/leaky.ts",
        "database-client-in-one-adapter src/modules/a/infrastructure/own-client.ts",
        "database-opened-only-by-index src/rooms/opens-database.ts",
        "sockets-only-in-platform-db src/modules/a/infrastructure/own-socket.ts",
        "domain-pure src/modules/a/domain/impure.ts",
        "http-no-infrastructure src/modules/a/http/leaky.ts",
        "modules-only-from-api src/reaches-in.ts",
        "modules-only-from-api src/uses-test.ts",
        "no-circular src/platform/ring-a.ts",
        "no-code-imports-tests src/uses-test.ts",
        "no-cross-module src/modules/b/b.module.ts",
        "platform-and-rooms-know-no-module src/platform/knows-module.ts",
        "platform-knows-no-room src/platform/knows-room.ts",
      ].sort(),
    );
  });

  it("the intended structure passes", () => {
    const { status, all } = cruise("good");
    expect(status, all).toBe(0);
  });
});
