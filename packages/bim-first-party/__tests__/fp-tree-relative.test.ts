/** @jest-environment node */
import { solveWet, type Edge } from "../src/fp-tree";

function tinyTree(min: number): Edge[] {
  return [
    { id: "feed", lengthFt: 20, insideIn: 1, c: 120, riseFt: 0, parent: -1, children: [1,2] },
    { id: "a", lengthFt: 100, insideIn: .8, c: 100, riseFt: 0, parent: 0,
      children: [], head: { id: "A", k: 10, min } },
    { id: "b", lengthFt: 5, insideIn: 1.5, c: 150, riseFt: 0, parent: 0,
      children: [], head: { id: "B", k: 3, min } },
  ];
}

test.each([1e-6, 1e-9, 1e-12, 1e-20, 1e-50])("checks normal finite synthetic rating %s by relative and absolute residual", min => {
  const es = tinyTree(min);
  const result = solveWet(es);
  for (const row of result.rows) {
    if (!row.headId) continue;
    const h = es.find(e => e.head?.id === row.headId)!.head!;
    const rated = (row.flowGpm / h.k) ** 2;
    expect(Math.abs(row.outletPsi - rated) / Math.max(row.outletPsi, rated)).toBeLessThan(1e-9);
    expect((h.min - row.outletPsi) / h.min).toBeLessThan(1e-9);
  }
  expect(Math.min(...result.rows.filter(r => r.headId).map(r => Math.abs(r.outletPsi - min) / min))).toBeLessThan(1e-9);
  const [feed, a, b] = result.rows;
  expect(Math.abs(feed!.flowGpm - a!.flowGpm - b!.flowGpm) / feed!.flowGpm).toBeLessThan(1e-9);
});

test("refuses abnormal friction intermediates", () => {
  const edges = tinyTree(7);
  edges[0]!.insideIn = 1e-65;
  expect(() => solveWet(edges)).toThrow("Abnormal hydraulic intermediate");
});
