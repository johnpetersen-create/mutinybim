import { defineExtensionPoint } from "../packs/contract";

/**
 * Words files write in one with a system's name ("Steampipe"), so an import can take the name apart. Add-ons
 * contribute them to `SYSTEM_NAME_WORDS_POINT` without changing a frozen `ServiceRow`. They only split a word that is
 * made up wholly of these and of the words of service labels; they never say what a system carries.
 */
export interface SystemNameWordsDef {
  /** Unique contribution id (e.g. `"pack.pipe_words"`). */
  readonly id: string;
  /** Single words in small letters, in the singular. Another add-on can give the same ones. */
  readonly words: readonly string[];
}

export const SYSTEM_NAME_WORDS_POINT = defineExtensionPoint<SystemNameWordsDef>({
  id: "kernel.system_name_words",
  version: 1,
  label: "Words in system names",
  idOf: (r) => r.id,
});

/** What is wrong with contributed rows, for the add-on checks. */
export function systemNameWordsProblems(items: readonly SystemNameWordsDef[]): string[] {
  return items.flatMap((r) => (r.words.length > 0 && r.words.every((word) => /^\p{Ll}{2,}$/u.test(word)) ? [] : [`system name words ${r.id} needs words, each one word of two or more small letters`]));
}
