import type { DiagramRoom } from "./diagram-room.ts";
import { PASS_HEADER } from "./limits.ts";
import type { Rooms } from "./ports.ts";

// The only way to a room. Whoever comes through brings a pass or a diagram that was already found to be theirs, never
// the request as it arrived: nothing a client writes in it gets to the object.
export const createDoor = (namespace: DurableObjectNamespace<DiagramRoom>): Rooms => ({
  enter: (pass) =>
    namespace
      .getByName(pass.diagramId)
      .fetch("https://room.invalid/", { headers: { upgrade: "websocket", [PASS_HEADER]: JSON.stringify(pass) } }),
  read: (diagram) => namespace.getByName(diagram.diagramId).read(diagram),
  save: (diagram, content) => namespace.getByName(diagram.diagramId).save(diagram, content),
  remove: (diagram) => namespace.getByName(diagram.diagramId).remove(diagram),
});
