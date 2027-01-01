import type { Diagram } from "../domain/diagram.ts";

export type Creation = { outcome: "created" | "existing"; diagram: Diagram } | { outcome: "limit_reached" | "taken" };

// Every operation is given the owner, and what belongs to someone else is the same as what does not exist: undefined.
export interface DiagramRepository {
  create(ownerId: string, diagram: { id: string; title: string }, limit: number): Promise<Creation>;
  list(ownerId: string): Promise<Diagram[]>;
  find(ownerId: string, id: string): Promise<Diagram | undefined>;
  rename(ownerId: string, id: string, title: string): Promise<Diagram | undefined>;
}
