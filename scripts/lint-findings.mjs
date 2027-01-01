#!/usr/bin/env node
// Every mistake that slips through leaves a rule here, so it never comes back. Runs in the lint, the gate and the
// pre-commit. Before looking at the repo each rule is tried on its own examples: one that misses its bad example, or
// flags its good one, protects nothing and breaks the build.
//
// A rule: { id, rule, why, appliesTo(path), check(tree, path) → nodes, bad: [example], good: [example] }
// An example is the code, or { path, text } when the rule depends on where the code is.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";

const started = Date.now();
const isTest = (path) => /(^|\/)test\//.test(path);
const isProduct = (path) => path.startsWith("src/") && path.endsWith(".ts") && !isTest(path);

// The module that owns each table: the only one that may name it, and only in its infrastructure/ folder.
const TABLE_OWNERS = { diagrams: "diagrams", diagram_contents: "diagrams" };

const parse = (path, text) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);

function find(node, matches, found = []) {
  if (matches(node)) found.push(node);
  ts.forEachChild(node, (child) => void find(child, matches, found));
  return found;
}

// The fixed text of a string or a template, with a mark where a value goes; null for any other node.
function textOf(node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node))
    return [node.head, ...node.templateSpans.map((s) => s.literal)].map((p) => p.text).join("${}");
  return null;
}
const isSqlTemplate = (node) =>
  ts.isTaggedTemplateExpression(node.parent) && ts.isIdentifier(node.parent.tag) && node.parent.tag.text === "sql";

const SQL = [
  /\bselect\b[\s\S]*\bfrom\b/i,
  /^\s*select\s+(?:[\d*'"$]|\w+\s*\()/i,
  /\binsert\s+into\b/i,
  /\bupdate\s+\S+\s+set\b/i,
  /\bdelete\s+from\b/i,
  /^\s*(?:create|alter|drop|truncate)\s+(?:table|view|index|schema|function|type|policy|role)\b/i,
  /^\s*(?:where|and|or|order\s+by|group\s+by|values|set)\s+["\w.]+\s*(?:=|<|>|\bin\b|\bi?like\b|\bis\b|$)/i,
];

// The name a call goes by: c.json(…) → json, Response.json(…) → json, new Response(…) → Response.
function calleeName(node) {
  if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return null;
  const callee = node.expression;
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : null;
}
// What the runtime calls on its own, for sockets that are already inside.
const ROOM_EVENTS = new Set(["webSocketMessage", "webSocketClose", "webSocketError", "alarm"]);
// Called, and nobody looks at what it says.
function isIgnored({ parent }) {
  if (ts.isAwaitExpression(parent) || ts.isVoidExpression(parent) || ts.isParenthesizedExpression(parent))
    return isIgnored(parent);
  return ts.isExpressionStatement(parent);
}
// Something that can be called on a room from outside and does not check whose diagram it is.
const isUncheckedWayIn = (node) =>
  (ts.isMethodDeclaration(node) ||
    ts.isAccessor(node) ||
    (ts.isPropertyDeclaration(node) && node.initializer && ts.isArrowFunction(node.initializer))) &&
  ts.isIdentifier(node.name) &&
  !ROOM_EVENTS.has(node.name.text) &&
  find(node, (inner) => ["#open", "#isOf"].includes(calleeName(inner)) && !isIgnored(inner)).length === 0;
const isLoggerCall = (node) =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  /(?:^|\.)(?:log|logger)$/.test(node.expression.expression.getText()) &&
  /^(?:trace|debug|info|warn|error|fatal)$/.test(node.expression.name.text);

// Names used inside the arguments of a call: properties read, keys written and variables given.
const namesIn = (call) =>
  (call.arguments ?? []).flatMap((argument) =>
    find(argument, (n) => ts.isIdentifier(n) || (ts.isStringLiteralLike(n) && isKey(n))),
  );
const isKey = (n) =>
  (ts.isPropertyAssignment(n.parent) && n.parent.name === n) ||
  (ts.isElementAccessExpression(n.parent) && n.parent.argumentExpression === n);
// An error handed over whole. Passing it to describeError(error), or naming a key `error`, is not that.
const isRawError = (n) =>
  ts.isIdentifier(n) &&
  /^(?:e|err|error|exception|reason)$/.test(n.text) &&
  !(ts.isPropertyAssignment(n.parent) && n.parent.name === n) &&
  !ts.isPropertyAccessExpression(n.parent) &&
  !(ts.isCallExpression(n.parent) && n.parent.expression.getText() === "describeError");

// { ...diagram } logs whatever the object holds, now or later. What a function gives back was chosen for the log.
const isWholeObject = (n) => ts.isSpreadAssignment(n) && !ts.isCallExpression(n.expression);

const FROM_TEST = /^[(\s]*(?:it|test|describe)\b/;
const SKIPS = /^(?:only|skip|todo|fails|skipIf|runIf)$/;
const ANSWERS = new Set(["json", "text", "html", "body", "newResponse", "Response", "HTTPException", "close"]);
const INTERNAL = /^(?:message|stack|cause|detail|hint|query|parameters|connectionString|databaseUrl|DATABASE_URL)$/;
const PRIVATE =
  /^(?:e?mail|\w*Email|name|\w+Name|title|xml|bpmn|content|contents|body|payload|text|token|\w*Token|jwt|authorization|cookie|password|secret|headers|message|stack|query|parameters|url|databaseUrl|DATABASE_URL)$/;

const RULES = [
  {
    id: "F-001",
    rule: "SQL is only written in the sql`…` template of the database port.",
    why: "There every value travels as a parameter. Text joined with a value is an injection waiting for its input.",
    appliesTo: isProduct,
    check: (tree) =>
      find(tree, (n) => {
        if (ts.isPropertyAccessExpression(n) && n.name.text === "unsafe") return true;
        const text = textOf(n);
        return text !== null && !isSqlTemplate(n) && SQL.some((pattern) => pattern.test(text));
      }),
    bad: [
      'const q = "select * from diagrams where id = \'" + id + "\'";',
      "const q = `delete from diagrams where id = ${id}`;",
      "const rows = await client.unsafe(text, [id]);",
      'let q = base; q += " where title = " + title;',
      "const rows = await run`select title from diagrams where id = ${id}`;",
    ],
    good: [
      "const rows = await sql`select title from diagrams where id = ${id}`;",
      "const rows = await sql<Row>`update diagrams set title = ${title} where id = ${id}`;",
      'const code = "select_failed"; const text = "Pick the diagram to update";',
    ],
  },
  {
    id: "F-002",
    rule: "An answer never carries the message, the stack or the connection data of an error: only one of our codes.",
    why: "What a driver or a library says of a failure names hosts, users and queries. The detail goes to the log, cleaned.",
    appliesTo: isProduct,
    check: (tree) =>
      find(tree, (n) => ANSWERS.has(calleeName(n)) && !isLoggerCall(n)).flatMap((call) =>
        namesIn(call).filter((n) => isRawError(n) || INTERNAL.test(n.text)),
      ),
    bad: [
      "app.onError((error, c) => c.json({ error: error.message }, 500));",
      "return c.text(String(error), 500);",
      "return new Response(JSON.stringify({ detail: err.stack }), { status: 500 });",
      "return Response.json({ error }, { status: 500 });",
      "return c.json({ status: 'unavailable', host: config.databaseUrl }, 503);",
      "throw new HTTPException(500, { message: e.message });",
      "socket.close(1011, error.message);",
    ],
    good: [
      'return c.json({ error: "internal_error" } satisfies ErrorBody, 500);',
      'logger.error("unhandled_error", describeError(error)); return c.json({ error: "not_found" }, 404);',
      "return c.json(health, 503);",
    ],
  },
  {
    id: "F-003",
    rule: "A log line carries ids and codes: no email, name, content of a diagram, token or raw error.",
    why: "Logs are read and kept outside the product, and nobody's work or identity belongs there.",
    appliesTo: isProduct,
    check: (tree) =>
      find(tree, isLoggerCall).flatMap((call) => [
        ...namesIn(call).filter((n) => isRawError(n) || PRIVATE.test(n.text)),
        ...(call.arguments ?? []).flatMap((argument) => find(argument, isWholeObject)),
      ]),
    bad: [
      'logger.info("diagram_saved", { ...diagram });',
      'logger.info("diagram_saved", { id, ...request.person });',
      'logger.info("signed_in", { name });',
      'logger.info("signed_in", { email });',
      'logger.info("share_opened", { token });',
      'logger.info("signed_in", { email: person.email });',
      'logger.info("diagram_saved", { id, what: diagram.xml });',
      'logger.info("diagram_saved", { title });',
      'logger.error("share_failed", { shareToken });',
      'logger.error("failed", { why: String(error) });',
      'deps.logger.error("failed", { why: error.message });',
      'logger.info("signed_in", { "email": value });',
    ],
    good: [
      'logger.info("diagram_saved", { diagramId: diagram.id, bytes: xml_size });',
      'logger.error("unhandled_error", { route: routePath(c), ...describeError(error) });',
    ],
  },
  {
    id: "F-004",
    rule: "Nothing writes to the console outside src/platform/logger/.",
    why: "A console.log skips the shape of the logger, and with it what may be logged.",
    appliesTo: (path) => isProduct(path) && !path.startsWith("src/platform/logger/"),
    check: (tree) => find(tree, (n) => ts.isIdentifier(n) && n.text === "console"),
    bad: ['console.log("here");', "console.error(error);", "const { log } = console;", "globalThis.console.debug(1);"],
    good: ['logger.info("room_opened", { diagramId });'],
  },
  {
    id: "F-005",
    rule: "A table is only named in the infrastructure/ folder of the module that owns it.",
    why: "Who may see a diagram is decided in one place. A query written elsewhere skips that decision.",
    appliesTo: isProduct,
    check: (tree, path) =>
      find(tree, (n) => {
        const text = textOf(n);
        if (text === null) return false;
        return Object.entries(TABLE_OWNERS).some(
          ([table, owner]) =>
            !path.startsWith(`src/modules/${owner}/infrastructure/`) &&
            new RegExp(
              String.raw`(?:\b(?:from|join|update|into|table|only)\s+|,\s*|\b(?:public|bpmnsmart)"?\.)"?(?:\w+"?\.)?"?${table}\b`,
              "i",
            ).test(text),
        );
      }),
    bad: [
      {
        path: "src/modules/versions/infrastructure/repository.ts",
        text: "sql`select 1 from diagrams where id = ${id}`;",
      },
      {
        path: "src/modules/diagrams/application/save.ts",
        text: 'sql`insert into "public"."diagrams" (title) values (${t})`;',
      },
      {
        path: "src/rooms/diagram-room.ts",
        text: "sql`select content from bpmnsmart.diagram_contents where diagram_id = ${id}`;",
      },
      {
        path: "src/platform/db/report.ts",
        text: "sql`select count(*) from versions v join public.diagrams d on true`;",
      },
    ],
    good: [
      {
        path: "src/modules/diagrams/infrastructure/repository.ts",
        text: "sql`select title from diagrams where id = ${id} and owner_id = ${owner}`;",
      },
      { path: "src/modules/diagrams/http/routes.ts", text: 'const path = "/diagrams/{id}"; const tag = "diagrams";' },
    ],
  },
  {
    id: "F-007",
    rule: "Every query on the tables of diagrams names the owner: `owner_id = ${…}`, or `owner_id` among what it inserts.",
    why: "What is someone else's must not come back at all. The integration tests also try every route as another person.",
    appliesTo: (path) => isProduct(path) && path.includes("/infrastructure/"),
    check: (tree) =>
      find(tree, (n) => {
        const text = ts.isTaggedTemplateExpression(n.parent ?? n) || ts.isTemplateExpression(n) ? textOf(n) : null;
        if (text === null || !/\b(?:from|join|update|into)\s+"?(?:\w+"?\.)?"?diagram(?:s|_contents)\b/i.test(text))
          return false;
        const code = text.replace(/--.*$/gm, "");
        return !/\bowner_id\s*=\s*\$\{\}/.test(code) && !/\binsert\s+into\s+\S+\s*\([^)]*\bowner_id\b/i.test(code);
      }),
    bad: [
      {
        path: "src/modules/diagrams/infrastructure/r.ts",
        text: "sql`select title from bpmnsmart.diagrams where id = ${id}`;",
      },
      { path: "src/modules/diagrams/infrastructure/r.ts", text: "sql`select id, owner_id from diagrams`;" },
      {
        path: "src/modules/diagrams/infrastructure/r.ts",
        text: "sql`delete from diagram_contents where diagram_id = ${id}`;",
      },
      {
        path: "src/modules/diagrams/infrastructure/r.ts",
        text: "sql`update diagrams set title = ${title} where id = ${id} -- owner_id = ${owner}\n`;",
      },
      {
        path: "src/modules/diagrams/infrastructure/r.ts",
        text: "sql`insert into diagrams (id, title) values (${id}, ${t})`;",
      },
    ],
    good: [
      {
        path: "src/modules/diagrams/infrastructure/r.ts",
        text: "sql`select title from bpmnsmart.diagrams d where d.id = ${id} and d.owner_id = ${owner}`;",
      },
      {
        path: "src/modules/diagrams/infrastructure/r.ts",
        text: "sql`insert into diagrams (id, owner_id) values (${id}, ${o})`;",
      },
      { path: "src/modules/diagrams/infrastructure/r.ts", text: "sql`select pg_advisory_xact_lock(${key})`;" },
    ],
  },
  {
    id: "F-008",
    rule: "A room is only reached through src/rooms/door.ts, which asks for a checked ticket or a diagram already found, and the room checks again whose it is.",
    why: "Any other way to the object would let in, or wake up, somebody nobody checked.",
    appliesTo: (path) => isProduct(path) && path !== "src/rooms/door.ts",
    check: (tree, path) =>
      find(
        tree,
        (n) =>
          (path === "src/rooms/diagram-room.ts" && isUncheckedWayIn(n)) ||
          (ts.isIdentifier(n) && /^(?:getByName|idFromName|idFromString|newUniqueId|getExisting)$/.test(n.text)) ||
          (ts.isIdentifier(n) &&
            n.text === "ROOMS" &&
            !ts.isPropertySignature(n.parent) &&
            !(ts.isCallExpression(n.parent.parent) && calleeName(n.parent.parent) === "createDoor")),
      ),
    bad: [
      "env.ROOMS.getByName(id).fetch(request);",
      "const rooms = env.ROOMS;",
      "const { ROOMS } = env;",
      "namespace.get(namespace.idFromName(id));",
      {
        path: "src/rooms/diagram-room.ts",
        text: "class DiagramRoom { async peek(diagram) { return this.#doc().encode(); } }",
      },
      {
        path: "src/rooms/diagram-room.ts",
        text: "class DiagramRoom { async peek(diagram) { await this.#open(diagram); return this.#doc().encode(); } }",
      },
      {
        path: "src/rooms/diagram-room.ts",
        text: "class DiagramRoom { get everything() { return this.#doc().encode(); } }",
      },
    ],
    good: [
      "const rooms = createDoor(env.ROOMS);",
      "interface Env { ROOMS: DurableObjectNamespace<DiagramRoom> }",
      { path: "src/rooms/door.ts", text: "namespace.getByName(pass.diagramId).read(diagram);" },
      {
        path: "src/rooms/diagram-room.ts",
        text: "class DiagramRoom { async read(diagram) { return this.#open(diagram); } alarm() {} #doc() {} }",
      },
    ],
  },
  {
    id: "F-009",
    rule: "The storage of a room is only touched in src/rooms/room-store.ts.",
    why: "Each write is a row out of the 100,000 a day of the whole account. Around the batches, one busy room spends them.",
    appliesTo: (path) => isProduct(path) && path !== "src/rooms/room-store.ts",
    check: (tree) =>
      find(
        tree,
        (n) =>
          ts.isIdentifier(n) &&
          n.text === "storage" &&
          !(ts.isNewExpression(n.parent.parent) && calleeName(n.parent.parent) === "RoomStore"),
      ),
    bad: [
      'this.ctx.storage.kv.put("whole", bytes);',
      "const { storage } = this.ctx;",
      "await ctx.storage.setAlarm(Date.now());",
      "const kept = ctx.storage;",
    ],
    good: ["this.#store = new RoomStore(ctx.storage);", "this.#store.writeDocument(document.pack());"],
  },
  {
    id: "F-006",
    rule: "No test is committed skipped, focused, conditional or expected to fail.",
    why: "A skipped test protects nothing and still looks like one; a focused one silently switches off its neighbours.",
    appliesTo: (path) => path.endsWith(".test.ts"),
    check: (tree) =>
      find(tree, (n) => {
        const name = ts.isPropertyAccessExpression(n)
          ? n.name.text
          : ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression)
            ? n.argumentExpression.text
            : null;
        const isCalled = (node) => ts.isCallExpression(node.parent) && node.parent.expression === node;
        // it.skip, (it).skip, it["skip"]… and the skip() a test calls on its own context.
        if (name !== null) return (SKIPS.test(name) && FROM_TEST.test(n.getText())) || (name === "skip" && isCalled(n));
        if (ts.isIdentifier(n)) return n.text === "skip" && isCalled(n);
        return (
          ts.isPropertyAssignment(n) &&
          (ts.isIdentifier(n.name) || ts.isStringLiteralLike(n.name)) &&
          /^(?:only|skip|todo|fails)$/.test(n.name.text) &&
          ts.isCallExpression(n.parent.parent) &&
          FROM_TEST.test(n.parent.parent.expression.getText())
        );
      }),
    bad: [
      '(it).skip("saves", () => {});',
      '(describe)["only"]("rooms", () => {});',
      'it("saves", { "skip": true }, () => {});',
      'it("saves", (ctx) => { ctx.skip(); });',
      'it("saves", ({ skip }) => { skip("later"); });',
      'it.skip("saves", () => {});',
      'describe.only("rooms", () => {});',
      'it["skip"]("saves", () => {});',
      'describe[`only`]("rooms", () => {});',
      'it.each([1])["skip"]("saves %s", () => {});',
      'it.skipIf(!ready)("saves", () => {});',
      'it("saves", { fails: true }, () => {});',
      'test.each([1]).skip("saves %s", () => {});',
    ],
    good: ['const x = list["skip"]; it("saves", { timeout: 9 }, () => {});', 'it.each([1])("saves %s", () => {});'],
  },
];

const asExample = (rule, example) =>
  typeof example === "string"
    ? { path: rule.id === "F-006" ? "test/x.test.ts" : "src/platform/x.ts", text: example }
    : example;
const flags = (rule, example) => {
  const { path, text } = asExample(rule, example);
  return rule.appliesTo(path) && rule.check(parse(path, text), path).length > 0;
};
const errors = RULES.flatMap((rule) => [
  ...rule.bad.flatMap((e, i) => (flags(rule, e) ? [] : [`${rule.id} is broken: it misses its bad example ${i + 1}`])),
  ...rule.good.flatMap((e, i) => (flags(rule, e) ? [`${rule.id} is broken: it flags its good example ${i + 1}`] : [])),
]);

// A table born in a migration without an owner would be watched by nobody.
const MIGRATIONS = "supabase/migrations";
let migrations = [];
try {
  migrations = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql"));
} catch {
  // A repo without migrations has no tables.
}
for (const file of migrations)
  for (const [, table] of readFileSync(`${MIGRATIONS}/${file}`, "utf8").matchAll(
    /\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?(?:"?\w+"?\.)?"?(\w+)/gi,
  ))
    if (!(table in TABLE_OWNERS))
      errors.push(`${MIGRATIONS}/${file} F-005 the table ${table} has no owner: add it to TABLE_OWNERS`);

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "*.ts"], {
  encoding: "utf8",
})
  .split("\n")
  .filter((f) => f !== "" && !f.startsWith("test/arch-fixtures/"));
for (const path of files) {
  const rules = RULES.filter((rule) => rule.appliesTo(path));
  if (rules.length === 0) continue;
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    continue; // deleted in the tree and still in the index
  }
  const tree = parse(path, text);
  for (const rule of rules)
    for (const node of rule.check(tree, path)) {
      const line = tree.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      errors.push(`${path}:${line} ${rule.id} ${rule.rule} → ${node.getText().replace(/\s+/g, " ").slice(0, 100)}`);
    }
}

for (const error of new Set(errors)) console.log(`ERROR ${error}`);
if (errors.length > 0) process.exit(1);
console.log(`findings: ${RULES.length} rules, ${files.length} files (${((Date.now() - started) / 1000).toFixed(1)}s)`);
