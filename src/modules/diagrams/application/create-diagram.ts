import { DEFAULT_TITLE, MAX_DIAGRAMS_PER_USER } from "../domain/diagram.ts";
import type { Creation, DiagramRepository } from "../ports/diagram-repository.ts";

// The id may come from the client, so that a creation sent twice is one diagram.
export const createDiagram = (
  repository: DiagramRepository,
  ownerId: string,
  { id = crypto.randomUUID(), title = DEFAULT_TITLE }: { id?: string | undefined; title?: string | undefined },
): Promise<Creation> => repository.create(ownerId, { id, title }, MAX_DIAGRAMS_PER_USER);
