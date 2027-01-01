// A diagram and whose it is. Nobody reaches a room without one that was checked: by a session or by a ticket.
export interface DiagramRef {
  diagramId: string;
  ownerId: string;
}

export type Permission = "view" | "edit";

// What a good ticket says.
export interface Pass extends DiagramRef {
  ticketId: string;
  userId: string;
  permission: Permission;
  expiresAt: number;
}

// The content in Postgres, as the room needs it. Only the room writes there.
export interface RoomContents {
  // null while nothing has been saved; undefined when there is no such diagram.
  read(diagram: DiagramRef): Promise<Uint8Array | null | undefined>;
  // When it was saved; undefined when there is no such diagram; "refused" when this content will never be taken. It
  // throws when it is worth trying again.
  save(diagram: DiagramRef, content: Uint8Array): Promise<Date | "refused" | undefined>;
  remove(diagram: DiagramRef): Promise<boolean>;
}

// What the API asks of a room. An error thrown inside loses its class on the way out, so each outcome has a name.
export type Saved =
  | { outcome: "saved"; updatedAt: Date }
  | { outcome: "too_often"; seconds: number }
  | { outcome: "too_large" | "incomplete" | "invalid" | "refused" | "no_diagram" | "unavailable" };
export type Read =
  { outcome: "read"; content: Uint8Array | null } | { outcome: "unreadable" | "no_diagram" | "unavailable" };
export type Removed = { outcome: "removed" | "no_diagram" | "unavailable" };

export interface Rooms {
  enter(pass: Pass): Promise<Response>;
  read(diagram: DiagramRef): Promise<Read>;
  save(diagram: DiagramRef, content: Uint8Array): Promise<Saved>;
  remove(diagram: DiagramRef): Promise<Removed>;
}

// Who may open a diagram, and to do what; undefined for whoever may not, or when it does not exist.
export type MayOpen = (
  userId: string,
  diagramId: string,
) => Promise<{ ownerId: string; permission: Permission } | undefined>;
