// SPDX-License-Identifier: Apache-2.0
/** What a file's name for a system says, in the words of the registered services' labels. */
import { activePackSet } from "../packs/scope";
import { SYSTEM_NAME_WORDS_POINT } from "../services/name-words";
import { activeServiceRegistry } from "../services/registry";

/** "SteamSupply" is two words. A digit or a sign parts words and is none itself. */
const wordsOf = (text: string): readonly string[] => text.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);

/** Every word of the labels of the services in force that a system can be of, and those the add-ons say files write in one with them. */
const known = (): ReadonlySet<string> => activePackSet().memo("kernel.service#system-words", () => new Set([
  ...activeServiceRegistry().rows.flatMap((row) => (row.asSystem ? wordsOf(row.label) : [])),
  ...activePackSet().items(SYSTEM_NAME_WORDS_POINT).flatMap((row) => row.words),
]));

/** A longer word is left whole: no name holds one, and taking it apart would take long. */
const LONGEST = 60;

/** The known words that `word` is made of end to end ("stormwater": storm, water), or null. */
function parts(word: string, words: ReadonlySet<string>): readonly string[] | null {
  for (let at = 2; at <= word.length - 2; at++) {
    const head = word.slice(0, at);
    const rest = words.has(head) ? parts(word.slice(at), words) : null;
    if (rest) return [head, ...rest];
  }
  const one = words.has(word) ? word : word.replace(/s$/, "");
  return words.has(one) ? [one] : null;
}

/**
 * The words of a name or a label, to compare one with the other. A plural is its singular, and a word made up
 * wholly of known ones is those. A known word inside any other word is not said.
 */
export function systemWords(text: string): readonly string[] {
  const words = known();
  return wordsOf(text).flatMap((word) => (word.length > LONGEST ? null : parts(word, words)) ?? [word]);
}
