interface DiagramRef {
  diagramId: string;
  ownerId: string;
}

// The content as Postgres has it, and the deletion of the diagram, which takes it along.
export interface DiagramContents {
  // null while nothing has been saved; undefined when there is no such diagram.
  read(diagram: DiagramRef): Promise<Uint8Array | null | undefined>;
  // When it was saved; undefined when there is no such diagram; "refused" when the table will never take it.
  save(diagram: DiagramRef, content: Uint8Array): Promise<Date | "refused" | undefined>;
  // Whether there was one.
  remove(diagram: DiagramRef): Promise<boolean>;
}

// The content as its room has it, which may be ahead of Postgres. The routes only know this one.
export interface LiveContent {
  read(
    diagram: DiagramRef,
  ): Promise<
    { outcome: "read"; content: Uint8Array | null } | { outcome: "unreadable" | "no_diagram" | "unavailable" }
  >;
  // Joined to what there is, as one more change.
  save(
    diagram: DiagramRef,
    content: Uint8Array,
  ): Promise<
    | { outcome: "saved"; updatedAt: Date }
    | { outcome: "too_often"; seconds: number }
    | { outcome: "too_large" | "incomplete" | "invalid" | "refused" | "no_diagram" | "unavailable" }
  >;
  remove(diagram: DiagramRef): Promise<{ outcome: "removed" | "no_diagram" | "unavailable" }>;
}
