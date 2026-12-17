/** Levenshtein distance for short lookup strings. Callers own normalization
 * and ranking. With adjacentSwaps, a transposed pair costs one edit (optimal
 * string alignment). Only the previous two rows can affect the next row. */
export function editDistance(a: string, b: string, { adjacentSwaps = false }: { adjacentSwaps?: boolean } = {}): number {
  if (a.length < b.length) [a, b] = [b, a];
  if (b.length === 0) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  let row = new Array<number>(b.length + 1);
  let older = adjacentSwaps ? new Array<number>(b.length + 1) : row;
  for (let i = 1; i <= a.length; i++) {
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let distance = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + cost);
      if (adjacentSwaps && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        distance = Math.min(distance, older[j - 2]! + 1);
      }
      row[j] = distance;
    }
    const next = adjacentSwaps ? older : previous;
    older = previous;
    previous = row;
    row = next;
  }
  return previous[b.length]!;
}
