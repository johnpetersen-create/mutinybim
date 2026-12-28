/** Count up a numbered label without rounding long identifiers or losing padding. */
export function trailingNumberSequence(label: string): ((index: number) => string) | null {
  const match = /[0-9]+$/.exec(label);
  if (!match) return null;
  const prefix = label.slice(0, match.index);
  const digits = match[0];
  const first = BigInt(digits);
  return (index) => prefix + (first + BigInt(index)).toString().padStart(digits.length, "0");
}
