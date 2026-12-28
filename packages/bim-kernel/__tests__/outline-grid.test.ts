/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** Which outline covers a point: nearby ones before very broad ones, and the newest of either for opaque paint. */
import { OutlineGrid } from "../src/outline-grid";
import type { Vec2 } from "../src/types";

interface Patch {
  readonly name: string;
  readonly outline: readonly Vec2[];
}

const square = (name: string, x: number, y: number, size: number): Patch => ({
  name, outline: [{ x, y }, { x: x + size, y }, { x: x + size, y: y + size }, { x, y: y + size }],
});
const within = (outline: readonly Vec2[], at: Vec2) => {
  const xs = outline.map((p) => p.x), ys = outline.map((p) => p.y);
  return at.x >= Math.min(...xs) && at.x <= Math.max(...xs) && at.y >= Math.min(...ys) && at.y <= Math.max(...ys);
};
const names = (patches: readonly Patch[]) => patches.map((p) => p.name);

describe("OutlineGrid", () => {
  it("returns broad and multi-cell candidates once, in insertion order, across a padded boundary", () => {
    const items = [square("far", 500, 500, 10), square("wide", -500, -500, 2000), square("next", 10, 0, 25)];
    const grid = new OutlineGrid(10, within, items);
    expect(names(grid.candidates(square("query", 0, 0, 9).outline))).toEqual(["wide"]);
    expect(names(grid.candidates(square("query", 0, 0, 9).outline, 2))).toEqual(["wide", "next"]);
    expect(names(grid.candidates(square("query", 0, 0, 10000).outline))).toEqual(["far", "wide", "next"]);
    expect(grid.candidates([])).toEqual([]);
  });

  // One cell is 10 wide, so 1,000 spans far more cells than a bucket list holds: those two are kept apart as broad.
  const roof = square("roof", 0, 0, 1000), room = square("room", 0, 0, 20), paper = square("paper", 0, 0, 1000), tag = square("tag", 5, 5, 5);

  it("lists nearby outlines first, then broad ones, each in the order they were added", () => {
    const grid = new OutlineGrid<Patch>(10, within, [roof, room, paper, tag]);
    expect(names(grid.at({ x: 7, y: 7 }))).toEqual(["room", "tag", "roof", "paper"]);
    expect(names(grid.inOrderAt({ x: 7, y: 7 }))).toEqual(["roof", "room", "paper", "tag"]);
    expect(names(grid.inOrderAt({ x: 500, y: 500 }))).toEqual(["roof", "paper"]);
    expect(names(grid.at({ x: 500, y: 500 }))).toEqual(["roof", "paper"]);
    expect(grid.at({ x: -5, y: -5 })).toEqual([]);
  });

  it("gathers each box candidate once in insertion order, even across cells or remote coordinates", () => {
    const remote = square("remote", 500, 500, 10);
    const grid = new OutlineGrid<Patch>(10, within, [roof, room, remote, paper, tag]);
    const start = { x: 0, y: 0 };
    expect(names(grid.nearBox(start, { x: 20, y: 20 }))).toEqual(["roof", "room", "paper", "tag"]);
    const all = ["roof", "room", "remote", "paper", "tag"];
    expect(names(grid.nearBox(start, { x: 1000, y: 1000 }))).toEqual(all);
    expect(names(grid.nearBox(start, { x: 1e20, y: 1e20 }))).toEqual(all);
  });

  it("finds the newest covering outline whether it is nearby or broad", () => {
    const at = { x: 7, y: 7 };
    expect(new OutlineGrid<Patch>(10, within, [roof, room, paper, tag]).lastAt(at)).toBe(tag);
    expect(new OutlineGrid<Patch>(10, within, [roof, room, tag, paper]).lastAt(at)).toBe(paper);
    // The newest two miss this point, so the search goes on to the older broad one.
    expect(new OutlineGrid<Patch>(10, within, [roof, tag]).lastAt({ x: 12, y: 12 })).toBe(roof);
    expect(new OutlineGrid<Patch>(10, within).lastAt(at)).toBeUndefined();
  });

  it("leaves out an outline with no points without disturbing the order of the rest", () => {
    const grid = new OutlineGrid<Patch>(10, within, [room, { name: "empty", outline: [] }, tag]);
    expect(names(grid.at({ x: 7, y: 7 }))).toEqual(["room", "tag"]);
  });
});
