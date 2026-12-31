/**
 * @jest-environment node
 *
 * Duct fittings are in the takeoff by size and type: a takeoff made to fit its
 * branch by the branch's size, a tee by its trunk's too, and an elbow made to
 * any turn by its angle. Before: nothing measured them.
 */
import { asElementId, takeoffTotals, type BimElement } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { MECHANICAL_PACK } from "../src";
import { FT, modelOf } from "../../bim-kernel/__tests__/q7-fixtures";

const IN = 25.4;
const rect = (w: number, h: number) => ({ shape: "rect", width: w * IN, height: h * IN });
const round = (d: number) => ({ shape: "round", diameter: d * IN });
const base = { version: 1, authoredRev: {}, domain: "duct", systemId: asElementId("sys"), levelId: asElementId("lvl-1") };
const record = (r: unknown) => r as BimElement;
const trunk = record({ ...base, id: "trunk", kind: "run_segment", start: { x: 0, y: 0, z: 0 }, end: { x: 20 * FT, y: 0, z: 0 }, size: rect(20, 10), links: {}, branches: [], flow: 0 });
const fitting = (id: string, fittingType: string, family: string | undefined, sizes: readonly object[], extra: Record<string, unknown> = {}) =>
  record({
    ...base, id, kind: "run_fitting", fittingType, label: fittingType, position: { x: 0, y: 0, z: 0 }, ...(family ? { family } : {}),
    ports: sizes.map((size, i) => ({ id: ["a", "b"][i], position: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 }, size })), ...extra,
  });
const on = { host: { segmentId: "trunk", s: 1000, side: 1 } };
const counts = (els: readonly BimElement[]) =>
  withPackSet(PackSet.create([MECHANICAL_PACK]), () => Object.fromEntries(takeoffTotals(modelOf([trunk, ...els]).elements).filter((l) => l.classId === "mep.run_fitting").map((l) => [l.sizeGroup, l.value])));

it("counts duct fittings by size and type", () => {
  const turn = (id: string, angleDeg: number) => fitting(id, "elbow", "duct.elbow.radius", [rect(12, 8), rect(12, 8)], { angleDeg });
  expect(counts([
    turn("e1", 90), turn("e2", 89.98), turn("e3", 45),
    fitting("c1", "tap", "duct.tap.conical", [round(8)], on),
    fitting("t1", "tap", "duct.tee.rect_vanes", [rect(10, 8)], on),
    // The same transition, drawn from either end.
    fitting("x1", "transition", "duct.transition.concentric", [rect(20, 10), rect(12, 8)]),
    fitting("x2", "transition", "duct.transition.concentric", [rect(12, 8), rect(20, 10)]),
  ])).toEqual({
    '12"x8" Smooth radius elbow, 90°': 2,
    '12"x8" Smooth radius elbow, 45°': 1,
    '8"Ø Conical tap': 1,
    '20"x10" x 10"x8" Rectangular tee with turning vanes': 1,
    '20"x10" x 12"x8" Concentric transition': 2,
  });
});

it("does not count a terminal set straight on the duct, which brings its own collar", () => {
  const face = record({ ...fitting("f", "tap", undefined, [round(8)], on), ports: [{ id: "face", position: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 }, size: round(8) }] });
  expect(counts([face])).toEqual({});
});
