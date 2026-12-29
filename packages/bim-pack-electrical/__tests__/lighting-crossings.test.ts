/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { builtinPartType, type Primitive, type Vec2 } from "@permitzip/bim-kernel";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { drawCircuitGraphics, layoutCircuitGraphics, type CircuitGraphic } from "../src/annotation/circuit-graphics";
import { roundWireCorners } from "../src/annotation/wire-corners";
import { drawControlLine } from "../src/annotation/wire-strokes";

const pt = (x: number, y: number) => ({ x, y });
const h = [pt(-10, 0), pt(10, 0)];
const v = [pt(0, -10), pt(0, 10)];
function wire(key: string, ...paths: Vec2[][]): CircuitGraphic {
  const dashed = key.startsWith("switch:");
  return {
    key, linkId: dashed ? null : key, kind: dashed ? "switch_leg" : "circuit",
    priority: dashed ? 0 : 2, dashed, paths, joins: paths.map((_, i) => ["f" + i, "f" + (i + 1)]),
    homeRun: null, numbers: [],
  };
}
const layout = (...wires: CircuitGraphic[]) => layoutCircuitGraphics(wires, p => p);

it("cuts the switch leg even if another span on that branch ends near the crossing", () => {
  const branch = wire("power", h, [pt(0.1, 0.2), pt(4, 3)]);
  const out = layout(branch, wire("switch:s", v));
  expect(out[0]?.lines).toEqual(branch.paths);
  expect(out[1]?.lines).toEqual([[pt(0, -10), pt(0, -1)], [pt(0, 1), pt(0, 10)]]);
});

it("does not cut a shared end, a T, a tangent bend or collinear runs", () => {
  for (const path of [[pt(0, -6), pt(0, 0)], [pt(-10, 0), pt(-9, 2)], [pt(-2, -3), pt(0, 0), pt(2, -3)], h]) {
    expect(layout(wire("feed", h), wire("switch:s", path))[1]?.lines).toEqual([path]);
  }
});

it("breaks an unrelated span even on the same circuit and keeps its home run intact", () => {
  const feed = { ...wire("feed", h), homeRun: { from: pt(0, -5), tip: pt(0, 5), memberId: "f1", label: "P-1" } };
  expect(layout(feed)[0]?.lines).toEqual([
    [pt(-10, 0), pt(-1, 0)], [pt(1, 0), pt(10, 0)], [pt(0, -5), pt(0, 5)],
  ]);
});

it("leaves readable space at oblique crossings and respects a priority override", () => {
  const leg = wire("switch:s", [pt(-8, -4), pt(8, 4)]);
  const feed = wire("feed", h);
  const pieces = layout(leg, feed)[0]!.lines;
  expect(pieces[0]!.at(-1)!.y).toBeCloseTo(-1);
  expect(pieces[1]![0]!.y).toBeCloseTo(1);
  const flipped = layout(feed, { ...leg, priority: 3 });
  expect(flipped[0]?.lines).toHaveLength(2);
  expect(flipped[1]?.lines).toEqual(leg.paths);
});

it("breaks a rounded control at a sampled vertex under a curved home run, not at the ends", () => {
  const arc = roundWireCorners([pt(-12, 0), pt(0, 0), pt(0, 12)], 3);
  const mid = arc[Math.floor(arc.length / 2)]!;
  const path = [pt(mid.x - 5, mid.y + 8), mid, pt(mid.x + 7, mid.y - 4)];
  const feed = { ...wire("feed"), homeRun: { from: path[0]!, tip: path[2]!, path, memberId: "s", label: "P-1" } };
  const out = layout(wire("switch:s", arc), feed);
  expect(out[0]?.lines).toHaveLength(2);
  expect(out[1]?.lines).toEqual([path]);
});

it("keeps the off part of a dash through short rounded corner segments in the native plan", () => {
  const b = new Building();
  const levelId = "lvl-1";
  const values = { switch_leg: "a" };
  b.ok({ type: "place_part", partId: "s", typeId: "sw", partType: builtinPartType("builtin:switch-single-pole@1")!.definition, levelId, position: pt(0, 0), values });
  b.ok({ type: "place_part", partId: "f", typeId: "light", partType: builtinPartType("builtin:troffer-2x4-led@1")!.definition, levelId, position: pt(3000, 2000), values });
  b.ok({ type: "create_view", viewId: "v", name: "Lights", viewType: "floor_plan", props: { level: "Level 1", discipline: "electrical", scale: 60 } });
  const view = b.head.elements.v;
  if (view?.kind !== "view") throw new Error("Missing plan");
  const shown = new Map(Object.values(b.head.elements).flatMap(e => e.kind === "part" ? [[e.id, e] as const] : []));
  const prims: Primitive[] = [];
  const out = drawCircuitGraphics({ prims, scale: 60, toPaper: p => pt(p.x / 60, p.y / 60), window: { min: pt(-100, -100), max: pt(100, 100) } },
    b.head, { ...view, props: { ...view.props, circuitGraphics: { style: "chamfered", chamferRadiusMm: 2 } } }, shown);
  const line = out[0]!.lines[0]!;
  expect(line.length).toBeGreaterThan(5);
  const ink = prims.filter((p): p is Extract<Primitive, { kind: "line" }> => p.kind === "line" && !!p.dash);
  const len = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
  const gaps = ink.slice(1).map((p, i) => len(ink[i]!.b, p.a));
  expect(gaps.some(gap => gap > 0.25)).toBe(true);
});

it("carries a low voltage dash-dot through a crop without making a line for every dot", () => {
  const prims: Primitive[] = [];
  // At 2.4 mm the first 2.2 mm dash is over. The dot starts at 3 mm,
  // including the 0.6 mm of blank paper still visible after clipping.
  drawControlLine(prims, [pt(0, 0), pt(1, 0), pt(2, 0), pt(1000, 0)], [2.2, 0.8, 0.45, 0.8], pt(2.4, -1), pt(900, 1));
  expect(prims).toMatchObject([{ kind: "line", a: pt(3, 0), b: pt(900, 0), dash: [0.45, 0.8, 2.2, 0.8] }]);
});

it("cuts just one side of a real crossing between device spans and skips duplicate samples", () => {
  const branch = wire("a", h, [pt(0, -10), pt(0, 0), pt(0, 0), pt(0, 10)]);
  expect(layout(branch)[0]?.lines).toEqual([h, [pt(0, -10), pt(0, -1)], [pt(0, 1), pt(0, 10)]]);
});
