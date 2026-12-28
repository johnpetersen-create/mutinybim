/** Every cost is written before the row that reads it. */
function missingCost(): never {
  throw new Error("The edit distance table is missing a cost.");
}

/** Levenshtein distance for short lookup strings. Callers own normalization
 * and ranking. With adjacentSwaps, a transposed pair costs one edit (optimal
 * string alignment). Only the previous two rows can affect the next row. */
export function editDistance(a: string, b: string, { adjacentSwaps = false }: { adjacentSwaps?: boolean } = {}): number {
  if (a.length < b.length) [a, b] = [b, a];
  if (b.length === 0) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  // Copies, not empty arrays: every cell is overwritten before it is read, and an array without holes is faster to read.
  let row = [...previous];
  let older = adjacentSwaps ? [...previous] : row;
  for (let i = 1; i <= a.length; i++) {
    row[0] = i;
    // The costs beside this one: to the left in this row, and above-left in the row before.
    let left = i, diagonal = i - 1;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const above = previous[j] ?? missingCost();
      let distance = Math.min(above + 1, left + 1, diagonal + cost);
      if (adjacentSwaps && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        distance = Math.min(distance, (older[j - 2] ?? missingCost()) + 1);
      }
      row[j] = distance;
      left = distance;
      diagonal = above;
    }
    const next = adjacentSwaps ? older : previous;
    older = previous;
    previous = row;
    row = next;
  }
  return previous[b.length] ?? missingCost();
}
