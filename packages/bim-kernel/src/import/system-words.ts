// SPDX-License-Identifier: Apache-2.0
/** What a file's name for a system says, in the words of the registered services' labels. */
import { activePackSet } from "../packs/scope";
import { activeServiceRegistry } from "../services/registry";

/** "SteamSupply" is two words. A digit or a sign parts words and is none itself. */
const wordsOf = (text: string): readonly string[] => text.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);

/** Words for the run itself, which files write in one with what it carries: "Stormdrain", "Ventstack". */
const RUN_WORDS = ["drain", "drainage", "duct", "line", "main", "pipe", "pipework", "piping", "riser", "sewer", "stack", "system"];

/** Every word of the labels of the services in force that a system can be of, and `RUN_WORDS`. */
const known = (): ReadonlySet<string> => activePackSet().memo("kernel.service#system-words", () =>
  new Set([...RUN_WORDS, ...activeServiceRegistry().rows.flatMap((row) => (row.asSystem ? wordsOf(row.label) : []))]));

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
 * wholly of known ones is those. A known word inside another word is not said: "Ventilation" says no "vent".
 */
export function systemWords(text: string): readonly string[] {
  const words = known();
  return wordsOf(text).flatMap((word) => parts(word, words) ?? [word]);
}
