# Glossary

One English name per concept, for the code, the tables, the routes and the web. In Spanish, the word the interface uses.

| Name | In the interface | What it is |
|---|---|---|
| `diagram` | diagrama | A BPMN drawing with its title. The unit that is saved, shared and versioned. Not "file", "process" or "document" |
| `content` | contenido | The binary state of the document of a diagram. A Yjs update that brings it whole. Its room keeps it |
| `title` | título | The name a person gives a diagram |
| `element` | elemento | Anything drawn in a diagram: a task, an event, a gateway, a flow, a pool |
| `flow` | flujo | A line that connects two elements. Not "edge" or "connection" |
| `pool`, `lane` | pool, carril | As in BPMN |
| `room` | sala | The real-time meeting point of a diagram: whoever has it open is connected to its room |
| `ticket` | pase | What opens a room, once and within a minute. The API gives it to whoever may open the diagram |
| `entry` | entrada | Each time a ticket opens a room |
| `change` | cambio | What somebody does to a document, as it travels: a Yjs update |
| `connection` | conexión | One open WebSocket to a room. A person with two tabs has two |
| `user` | usuario | Someone who signed in |
| `session` | sesión | The proof of who a user is: a token that Supabase Auth signs and the API checks on every request |
| `guest` | invitado | Someone who came in through a share link without an account |
| `owner` | dueño | The user a diagram belongs to |
| `share link` | enlace | An address that gives access to a diagram. In code, `share` |
| `permission` | permiso | What a share link allows: `view` or `edit` |
| `version` | versión | A saved state of a diagram that can be looked at, compared and restored |
| `presence` | presencia | Who is in the room and where their cursor is |
| `import`, `export` | importar, exportar | From and to a BPMN 2.0 XML file |
| `scenario` | escenario | A case of a user story, with a key such as `H00-04` |
