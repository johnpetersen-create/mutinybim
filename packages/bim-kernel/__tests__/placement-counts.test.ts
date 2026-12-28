// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId } from "../src/types";
import { nearbyPlacements, reconcilePlacements } from "../src/placement-counts";

const placed = (id: string, mark: string | null, quantity = 1, color = "red", at: string | null = "1") => ({
  id: asElementId(id), mark, item: { color, size: 2 }, quantity,
  location: at ? { id: asElementId(at), label: "Level " + at } : null,
});

test("groups equal attributes independently of property order and retains weighted location counts", () => {
  const records = [
    placed("a", "X", 2), { ...placed("b", "X"), item: { size: 2, color: "red" } },
    placed("c", "X", 3, "red", "2"), placed("d", "X", 4, "red", null),
    placed("e", null),
  ];
  const result = reconcilePlacements(records, new Map([["X", 10], ["absent", 0]]));
  if ("refused" in result) throw new Error(result.refused);
  expect(result.quantity).toBe(11);
  expect(result.rows).toMatchObject([
    { mark: "X", ids: ["a", "b", "c", "d"], quantity: 10, locations: [
      { id: "1", label: "Level 1", quantity: 3 }, { id: "2", quantity: 3 }, { id: null, label: null, quantity: 4 },
    ] },
    { mark: null, ids: ["e"] },
  ]);
  expect(result.differences).toEqual([]);
  expect(result.multipleMarks).toEqual([]);
});

test("compares one mark across different products, and one product across marks", () => {
  const records = [placed("a", "A", 3), placed("b", "A", 2, "blue"), placed("c", "__proto__")];
  const result = reconcilePlacements(records, new Map([["none", 2], ["A", 4]]));
  if ("refused" in result) throw new Error(result.refused);
  expect(result.byMark.get("A")?.rows).toHaveLength(2);
  expect(result.multipleMarks).toMatchObject([[{ mark: "A" }, { mark: "__proto__" }]]);
  expect(result.differences).toEqual([
    { mark: "none", kind: "not_placed", placed: 0, expected: 2, ids: [] },
    { mark: "A", kind: "counts_differ", placed: 5, expected: 4, ids: ["a", "b"] },
    { mark: "__proto__", kind: "not_listed", placed: 1, expected: null, ids: ["c"] },
  ]);
  expect(reconcilePlacements(records)).toMatchObject({ differences: [] });
  expect(reconcilePlacements(records, new Map())).toMatchObject({ differences: [{ mark: "A" }, { mark: "__proto__" }] });
});

test("rejects invalid counts and unsafe totals before rounding", () => {
  for (const n of [NaN, -1, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(reconcilePlacements([placed("a", "X", n)])).toHaveProperty("refused");
    expect(reconcilePlacements([], new Map([["X", n]]))).toHaveProperty("refused");
  }
  expect(reconcilePlacements([placed("a", "X", Number.MAX_SAFE_INTEGER), placed("b", "X")])).toHaveProperty("refused");
  expect(reconcilePlacements([], new Map([[" ", 1]]))).toHaveProperty("refused");
});

test("returns inclusive nearby pairs once, preserving caller data, levels and exact coincidences", () => {
  const row = (id: string, x: number, y: number, levelId = "G") => ({ id, levelId, position: { x, y } });
  const rows = [row("a", 0, 0), row("b", -3, -4), row("c", 0, 0), row("d", 0, 0, "U"), row("e", 0, 5.01)];
  const pairs = (tolerance: number) => [...nearbyPlacements(rows, tolerance)].map(([a, b]) => [a.id, b.id]);
  expect(pairs(5)).toEqual([["b", "a"], ["a", "c"], ["b", "c"]]);
  expect(pairs(0)).toEqual([["a", "c"]]);
  expect(pairs(-1)).toEqual([]);
  expect(pairs(NaN)).toEqual([]);
  expect(rows.map(r => r.id)).toEqual(["a", "b", "c", "d", "e"]);
});

test("matches direct distance checks across grid boundaries and coincident x coordinates", () => {
  const rows = Array.from({ length: 640 }, (_, i) => ({ id: String(i), position: { x: i % 8 - 4, y: i * 17 % 257 - 140 }, levelId: String(i % 3) }));
  const key = (a: string, b: string) => [a, b].sort().join("/");
  const expected = rows.flatMap((a, i) => rows.slice(0, i).flatMap(b => a.levelId === b.levelId &&
    Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y) <= 3 ? [key(a.id, b.id)] : []));
  expect([...nearbyPlacements(rows, 3)].map(([a, b]) => key(a.id, b.id)).sort()).toEqual(expected.sort());
});
