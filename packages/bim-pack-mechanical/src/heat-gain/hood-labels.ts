/** Hood phrases shared by kitchen heat tables and pasted equipment descriptions. */
export const HOODED_WORDS: ReadonlySet<string> = new Set(["hooded", "under hood", "under a hood"]);
export const UNHOODED_WORDS: ReadonlySet<string> = new Set(["unhooded", "not hooded", "no hood"]);

/** PDF and spreadsheet cells can separate the words of a hood label with extra spaces. */
export function hoodLabel(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}
