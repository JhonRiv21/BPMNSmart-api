-- The limit of a document is 2 MiB, and the room is the one that applies it. The table takes twice as much: with the same
-- figure in both places, a document a few bytes over it could never be saved again.
alter table bpmnsmart.diagram_contents
  drop constraint diagram_contents_content_check,
  add constraint diagram_contents_content_check check (octet_length(content) between 1 and 4194304);
