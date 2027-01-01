import type { DiagramRoom } from "../../rooms/diagram-room.ts";

// What the platform hands the Worker: the bindings of wrangler.jsonc plus the variables of .dev.vars.example.
export interface Env {
  ROOMS: DurableObjectNamespace<DiagramRoom>;
  AUTH_AUDIENCE: string;
  AUTH_ISSUER: string;
  DATABASE_URL: string;
  PREPARED_STATEMENTS?: string;
  ROOM_TICKET_SECRET: string;
  ROOM_TICKET_SECRET_PREVIOUS?: string;
  WEB_ORIGINS: string;
}
