/**
 * @jest-environment node
 *
 * Floors on a piping isometric. A floor has no one height across an isometric:
 * the same level is drawn higher for a pipe further back. Each floor is marked
 * on every standing pipe at that pipe's own place, never as one line across.
 */
import { ISOMETRIC_AZIMUTHS, ONE_LINE_TEXT_MM, asElementId, oneLineTextHeight, type DiagramNode, type DiagramPipe, type OneLineItem, type RiserLevel } from "@permitzip/bim-kernel";
import { layoutPipingIsometric, projectIsometric } from "../src/diagrams/isometric-layout";

import { ISOMETRIC_AZIMUTHS as plumbingCorners, type IsometricAzimuth } from "../src";

it("re-exports all four kernel corners from the plumbing package", () => {
  const legacy: readonly IsometricAzimuth[] = plumbingCorners;
  expect(legacy).toBe(ISOMETRIC_AZIMUTHS);
  expect([...legacy].sort()).toEqual(["ne", "nw", "se", "sw"]);
});

const FT = 304.8;
type P3 = { readonly x: number; readonly y: number; readonly z: number };
const pipe = (id: string, a: P3, b: P3): DiagramPipe => ({ elementId: asElementId(id), systemKind: "sanitary", a, b });
const stack = (id: string, xFt: number, yFt: number, fromFt = -2, toFt = 26) => pipe(id, { x: xFt * FT, y: yFt * FT, z: fromFt * FT }, { x: xFt * FT, y: yFt * FT, z: toFt * FT });
const LEVELS: readonly RiserLevel[] = [
  { id: asElementId("l1"), name: "Level 1", elevationMm: 0 },
  { id: asElementId("l2"), name: "Level 2", elevationMm: 12 * FT },
];
const NONE: readonly DiagramNode[] = [];
type Line = Extract<OneLineItem, { shape: "line" }>;
type Text = Extract<OneLineItem, { shape: "text" }>;
const marksOf = (items: readonly OneLineItem[]) => items.filter((i): i is Line => i.shape === "line" && i.nodeId === "floors");
const namesOf = (items: readonly OneLineItem[]) => items.filter((i): i is Text => i.shape === "text" && i.nodeId === "floors");
const drawn = (items: readonly OneLineItem[], id: string) => items.filter((i): i is Line => i.shape === "line" && i.nodeId === `pipe:${id}` && i.weight !== "thin").flatMap((l) => l.points);

describe("floors marked on a piping isometric", () => {
  const near = stack("near", 0, 0);
  const far = stack("far", 40, 30);

  it.each(ISOMETRIC_AZIMUTHS)("marks each floor at each stack's own height, seen from the %s", (azimuth) => {
    const out = layoutPipingIsometric(NONE, [near, far], { azimuth, levels: LEVELS, showFloorDatums: true });
    const marks = marksOf(out.items);
    expect(marks).toHaveLength(4);
    for (const s of [near, far]) {
      const points = drawn(out.items, s.elementId);
      const x = points[0]!.x;
      const foot = Math.min(...points.map((p) => p.y));
      const own = marks.filter((m) => m.points[0].x < x && m.points[1].x > x).map((m) => m.points[0].y);
      // 2 ft and 14 ft above the stack's foot, at the scale drawn.
      expect(own).toHaveLength(2);
      expect(own[0]! - foot).toBeCloseTo(2 * FT * out.scale, 1);
      expect(own[1]! - foot).toBeCloseTo(14 * FT * out.scale, 1);
    }
    // The far stack's floors are drawn higher by what the projection lifts it, which one line across the sheet can't show.
    const lift = (projectIsometric(far.a, azimuth).y - projectIsometric(near.a, azimuth).y) * out.scale;
    expect(Math.abs(lift)).toBeGreaterThan(1);
  });

  it("names each mark, clear of the pipes, and gives sizes room beside it", () => {
    const { items } = layoutPipingIsometric(NONE, [near, far], { levels: LEVELS, showFloorDatums: true });
    expect(namesOf(items).map((t) => t.lines[0]!.text)).toEqual(["LEVEL 1 (0'-0\")", "LEVEL 1 (0'-0\")", "LEVEL 2 (12'-0\")", "LEVEL 2 (12'-0\")"]);
    for (const t of namesOf(items)) for (const s of [near, far]) {
      const points = drawn(items, s.elementId);
      const ys = points.map((p) => p.y);
      const beside = points[0]!.x < t.at.x || points[0]!.x > t.at.x + t.widthMm;
      expect(beside || Math.min(...ys) > t.at.y || Math.max(...ys) < t.at.y - 5).toBe(true);
    }
  });

  it("marks only the floors a pipe passes, and no pipe lying along a floor", () => {
    const { items } = layoutPipingIsometric(NONE, [stack("low", 0, 0, -2, 8), pipe("drain", { x: 0, y: 0, z: -2 * FT }, { x: 40 * FT, y: 0, z: 1 * FT })], { levels: LEVELS, showFloorDatums: true });
    expect(namesOf(items).map((t) => t.lines[0]!.text)).toEqual(["LEVEL 1 (0'-0\")"]);
    expect(marksOf(items)).toHaveLength(1);
  });

  it("gives pipes side by side one mark, and names a floor once however crowded", () => {
    // Moving 1 ft in both x and y keeps a pipe at the same place across the sheet; moving x up and y down keeps its height.
    const pair = layoutPipingIsometric(NONE, [stack("a", 0, 0), stack("b", 0.5, -0.5)], { levels: LEVELS.slice(0, 1), showFloorDatums: true });
    expect(marksOf(pair.items)).toHaveLength(1);
    const forest = Array.from({ length: 12 }, (_, i) => stack(`s${i}`, 2 * i, i % 2 ? 0.7 : 0));
    const crowded = layoutPipingIsometric(NONE, forest, { levels: LEVELS, showFloorDatums: true });
    const texts = namesOf(crowded.items);
    expect(new Set(texts.map((t) => t.lines[0]!.text)).size).toBe(2);
    // Every mark has a name: one with no room is left out, not drawn bare.
    expect(marksOf(crowded.items)).toHaveLength(texts.length);
  });

  it("prints levels at one height, or close to it, apart", () => {
    const level = (id: string, name: string, elevationMm: number): RiserLevel => ({ id: asElementId(id), name, elevationMm });
    const same = layoutPipingIsometric(NONE, [near], { levels: [...LEVELS, level("b2", "Annex 2", 12 * FT)], showFloorDatums: true });
    expect(marksOf(same.items)).toHaveLength(2);
    expect(namesOf(same.items).map((t) => t.lines.map((l) => l.text))).toEqual([["LEVEL 1 (0'-0\")"], ["LEVEL 2", "ANNEX 2 (12'-0\")"]]);
    // Three levels 1 in. apart: one beside its mark on each side, the third on a leader, none over another.
    const step = layoutPipingIsometric(NONE, [near], { levels: [level("a", "A", 0), level("b", "B", 25.4), level("c", "C", 50.8)], showFloorDatums: true });
    const boxes = namesOf(step.items).map((t) => ({ x0: t.at.x, x1: t.at.x + t.widthMm, y0: t.at.y - 3, y1: t.at.y }));
    expect(boxes).toHaveLength(3);
    boxes.forEach((p, i) => boxes.slice(i + 1).forEach((q) => expect(p.x0 < q.x1 && p.x1 > q.x0 && p.y0 < q.y1 && p.y1 > q.y0).toBe(false)));
    expect(marksOf(step.items).filter((l) => !l.dashed)).toHaveLength(1);
  });

  it("leaves the names room inside the width asked for", () => {
    const long = { id: asElementId("m"), name: "Mezzanine over the workshop and the loading bay", elevationMm: 6 * FT };
    const { items, extent } = layoutPipingIsometric(NONE, [near, stack("east", 26, 0)], { levels: [...LEVELS, long], showFloorDatums: true, maxWidthMm: 200 });
    expect(extent.max.x - extent.min.x).toBeLessThanOrEqual(200.01);
    // A long name wraps, and the short ones keep to one line.
    for (const t of namesOf(items)) expect(oneLineTextHeight(t.lines, t.widthMm, ONE_LINE_TEXT_MM) > 5).toBe(t.lines[0]!.text.startsWith("MEZZ"));
    // Not squeezed: the two stacks are still 30° apart on the sheet.
    const [a, b] = ["near", "east"].map((id) => drawn(items, id).reduce((p, q) => (q.y < p.y ? q : p)));
    expect((b!.y - a!.y) / (b!.x - a!.x)).toBeCloseTo(Math.tan(Math.PI / 6), 2);
  });

  it("draws no floors unless asked", () => {
    expect(marksOf(layoutPipingIsometric(NONE, [near, far], { levels: LEVELS }).items)).toHaveLength(0);
  });
});
