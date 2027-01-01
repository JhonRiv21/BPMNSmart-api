export interface Diagram {
  id: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
}

export const MAX_TITLE_LENGTH = 120;
export const MAX_CONTENT_BYTES = 2 * 1024 * 1024;
export const MAX_DIAGRAMS_PER_USER = 200;
export const DEFAULT_TITLE = "Untitled diagram";

// Without the spaces around it. Counted as a person counts, so an emoji is one; control characters are refused, and
// Postgres would not even store some of them.
export function isTitle(trimmed: string): boolean {
  const { length } = [...trimmed];
  return length >= 1 && length <= MAX_TITLE_LENGTH && !/[\p{Cc}\p{Cs}]/u.test(trimmed);
}
