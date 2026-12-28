/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import type { MergePart } from "../src/branches/merge-types";
import { groupLandingParts } from "../src/branches/merge-deps";
import { asElementId } from "../src/types";

type Id = MergePart["elementIds"][number];
const part = (discipline: string, ...ids: string[]): MergePart => ({ discipline, elementIds: ids.map(asElementId), responsibilityIds: [] });
const waits = (deps: Record<string, string[]>) => new Map<Id, Id[]>(Object.entries(deps).map(([id, on]) => [asElementId(id), on.map(asElementId)]));
const landed = (parts: MergePart[], deps: Record<string, string[]>) => groupLandingParts(parts, waits(deps)).map((g) => g.disciplines);

it("lands what a part needs before the part itself", () => {
  const parts = [part("electrical", "panel"), part("architecture", "wall"), part("structure", "slab")];
  expect(landed(parts, { panel: ["wall"], wall: ["slab"] })).toEqual([["structure"], ["architecture"], ["electrical"]]);
});

it("lands parts that wait on each other together, in the order they were listed", () => {
  const parts = [part("electrical", "panel"), part("architecture", "wall"), part("structure", "slab"), part("mechanical", "duct")];
  const deps = { panel: ["slab"], slab: ["wall"], wall: ["panel"], duct: ["wall"] };
  expect(landed(parts, deps)).toEqual([["electrical", "architecture", "structure"], ["mechanical"]]);
  expect(groupLandingParts(parts, waits(deps))[0]?.elementIds).toEqual(["panel", "wall", "slab"]);
});

it("keeps two loops apart when one only waits on the other", () => {
  const parts = [part("a", "a"), part("b", "b"), part("c", "c"), part("d", "d")];
  expect(landed(parts, { a: ["b"], b: ["a", "c"], c: ["d"], d: ["c"] })).toEqual([["c", "d"], ["a", "b"]]);
});

it("lands model settings first unless they wait on something", () => {
  const parts = [part("structure", "slab"), part("model_settings", "settings")];
  expect(landed(parts, {})).toEqual([["model_settings"], ["structure"]]);
  expect(landed(parts, { settings: ["slab"] })).toEqual([["structure"], ["model_settings"]]);
});

it("follows a chain of 20,000 waits without running out of stack", () => {
  const parts = Array.from({ length: 20_000 }, (_, i) => part(`d${i}`, `e${i}`));
  const deps = Object.fromEntries(parts.slice(1).map((_, i) => [`e${i}`, [`e${i + 1}`]]));
  const order = landed(parts, deps);
  expect(order).toHaveLength(20_000);
  expect(order[0]).toEqual(["d19999"]);
  expect(order.at(-1)).toEqual(["d0"]);
});
