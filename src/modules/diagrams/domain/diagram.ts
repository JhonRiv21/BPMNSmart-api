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

// The form a title is kept in: "é" is one character, however it was typed.
export const normalizeTitle = (title: string) => title.trim().normalize("NFC");

// Refused anywhere: what Postgres cannot store, and what makes the text around it read backwards.
const FORBIDDEN = /[\p{Cc}\p{Cs}\u202A-\u202E\u2066-\u2069]/u;
// Something that can be seen: not only spaces, fillers, marks with no letter under them, the place of an object that is
// not there, or characters no font has to know.
const VISIBLE =
  /[^\p{Z}\p{M}\p{Cc}\p{Cf}\p{Co}\p{Default_Ignorable_Code_Point}\p{Noncharacter_Code_Point}\u2800\uFFFC]/u;
// A title is one line. To be asked before normalizing: trimming takes these for spaces.
export const isOneLine = (title: string) => !/[\u2028\u2029]/.test(title);

// For a title already normalized. It counts code points, as Postgres does: a family emoji, made of several, is several.
export function isTitle(title: string): boolean {
  return [...title].length <= MAX_TITLE_LENGTH && VISIBLE.test(title) && !FORBIDDEN.test(title);
}
