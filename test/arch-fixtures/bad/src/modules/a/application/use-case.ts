import { rule } from "../domain/rule.ts"; import type { Port } from "../ports/port.ts"; export const run = (p: Port) => p.read() + rule;
