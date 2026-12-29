// SPDX-License-Identifier: Apache-2.0
/** A short, stable id part from a text (FNV-1a, base 36): the same imported shape or list name gets the same id on each import. */
export function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}
