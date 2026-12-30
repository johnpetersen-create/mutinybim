import type { Vec2 } from "@permitzip/bim-kernel";

/**
 * Places on a P&ID, as its records store them. Millimetres on the paper, x to the right and y down:
 *
 *   120,45          a point
 *   @VALVE-A            where the symbol VALVE-A sits now (its tag, or its record's id)
 *   @VALVE-A,45         under or over VALVE-A: its x, and a y of your own
 *   120,@VALVE-A        level with VALVE-A: an x of your own, and its y
 *
 * A pipe that names its symbols follows them when somebody moves one.
 */
const NUMBER = /^-?\d+(\.\d+)?$/;
const coordinate = (s: string): boolean => NUMBER.test(s) || /^@[^\s,]+$/.test(s);

const isPlace = (token: string): boolean => {
  const parts = token.split(",");
  return parts.length === 2 ? parts.every(coordinate) : parts.length === 1 && /^@[^\s,]+$/.test(token);
};
export const words = (s: string): string[] => s.trim().split(/\s+/).filter(Boolean);

/** A place and what follows its last slash ("120,45/start"); the slash and the word are optional. */
export function splitPlace(token: string): { readonly place: string; readonly option: string } {
  const slash = token.lastIndexOf("/");
  // A tag may hold a slash itself, so only a short word of letters after the last one is an option.
  return slash > 0 && /^[a-z]+$/.test(token.slice(slash + 1)) ? { place: token.slice(0, slash), option: token.slice(slash + 1) } : { place: token, option: "" };
}

/** Null when every place in `text` reads, else what is wrong, in words. */
export function placesProblem(field: string, text: string, options: readonly string[] = []): string | null {
  for (const token of words(text)) {
    const { place, option } = splitPlace(token);
    if (!isPlace(place) || (option !== "" && !options.includes(option))) {
      const example = options.length > 0 ? `120,45/${options[0] ?? ""}` : "120,45 160,45";
      return `${field} takes places in millimetres on the paper, like "${example}", or a symbol's name, like "@VALVE-A" or "@VALVE-A,45". "${token}" is not one.`;
    }
  }
  return null;
}

/** The names of the symbols a text of places leans on. */
export function namesIn(text: string): string[] {
  return words(text).flatMap((token) => splitPlace(token).place.split(",").flatMap((c) => (c.startsWith("@") ? [c.slice(1)] : [])));
}

/** A place in drawing millimetres (y up), or null when it names a symbol that isn't on this P&ID. */
export function placeAt(token: string, symbolAt: (name: string) => Vec2 | null): Vec2 | null {
  const [first = "", second] = token.split(",");
  const named = (c: string): Vec2 | null => (c.startsWith("@") ? symbolAt(c.slice(1)) : null);
  if (second === undefined) return named(first);
  const x = NUMBER.test(first) ? Number(first) : named(first)?.x;
  const y = NUMBER.test(second) ? -Number(second) : named(second)?.y;
  return x === undefined || y === undefined ? null : { x, y };
}
