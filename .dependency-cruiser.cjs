const notTests = "/test/";

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-cross-module",
      comment: "A module never imports another one: it asks for what it needs through a port of its own.",
      severity: "error",
      from: { path: "^src/modules/([^/]+)/" },
      to: { path: "^src/modules/", pathNot: "^src/modules/$1/" },
    },
    {
      name: "modules-only-from-api",
      comment: "Only src/api.ts mounts the modules, and only through their *.module.ts.",
      severity: "error",
      from: { path: "^src/", pathNot: ["^src/modules/", notTests] },
      to: { path: "^src/modules/", pathNot: "\\.module\\.ts$" },
    },
    {
      name: "platform-and-rooms-know-no-module",
      severity: "error",
      from: { path: "^src/(platform|rooms)/" },
      to: { path: "^src/modules/|^src/(api|index)\\.ts$" },
    },
    {
      name: "platform-knows-no-room",
      comment: "Except the type of the binding.",
      severity: "error",
      from: { path: "^src/platform/", pathNot: "^src/platform/config/env\\.ts$" },
      to: { path: "^src/rooms/" },
    },
    {
      name: "domain-pure",
      comment: "domain/ is plain code: no platform, no network, no other layer, no package.",
      severity: "error",
      from: { path: "^src/modules/[^/]+/domain/", pathNot: notTests },
      to: { path: "^src/platform/|/(application|ports|infrastructure|http)/|node_modules/|^cloudflare:|^node:" },
    },
    {
      name: "application-only-through-ports",
      severity: "error",
      from: { path: "^src/modules/[^/]+/(application|ports)/", pathNot: notTests },
      to: { path: "/(infrastructure|http)/|^src/platform/db/|node_modules/(postgres|hono)/" },
    },
    {
      name: "http-no-infrastructure",
      comment: "A route calls a use case, never a repository.",
      severity: "error",
      from: { path: "^src/modules/[^/]+/http/", pathNot: notTests },
      to: { path: "/infrastructure/|^src/platform/db/" },
    },
    {
      name: "database-client-in-one-adapter",
      comment: "The production route to Postgres is not decided: changing it must touch src/platform/db only.",
      severity: "error",
      from: { path: "^src/", pathNot: "^src/platform/db/" },
      to: { path: "node_modules/(postgres|pg)/" },
    },
    {
      name: "database-opened-only-by-index",
      comment: "Whoever needs the database is given it: opening another connection would skip the configuration.",
      severity: "error",
      from: { path: "^src/", pathNot: ["^src/index\\.ts$", notTests] },
      to: { path: "^src/platform/db/postgres-database\\.ts$" },
    },
    {
      name: "sockets-only-in-platform-db",
      severity: "error",
      from: { path: "^src/", pathNot: "^src/platform/db/" },
      to: { path: "^cloudflare:sockets$" },
    },
    {
      name: "no-code-imports-tests",
      severity: "error",
      from: { path: "^src/", pathNot: notTests },
      to: { path: "(^|/)test/" },
    },
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true, viaOnly: { dependencyTypesNot: ["type-only"] } },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["workerd", "import", "default", "types"],
      extensions: [".ts", ".js"],
    },
  },
};
