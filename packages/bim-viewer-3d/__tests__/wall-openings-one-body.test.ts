/**
 * @jest-environment node
 *
 * A wall with a round sleeve is drawn as one closed body. It was drawn as the
 * kernel's blocks, dozens of thin upright ones round the hole, each with its
 * own sides. The sides of two that touch lie inside the wall, and they showed
 * as strips the hole's width and the wall's full height.
 *
 * A lone sleeve was already one body. The strips came with a door in the same
 * wall, a mitred corner or a sloped top, so those are the cases here.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { hostSolidBlocks, wallBodyProfile, type BimElement, type ModelState, type Wall } from "@permitzip/bim-kernel";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { MM } from "../src/coords";
import { elementSolids, type Solid } from "../src/native-geometry";
import { prismsSolid } from "../src/prism-mesh";

installFirstPartyAddOns();

type Point = readonly [number, number, number];
type Triangle = readonly [Point, Point, Point];

const HEIGHT = 3000;
const THICK = 200;

function wall(m: Log, id: string, start: { x: number; y: number }, end: { x: number; y: number }, roof?: string): void {
  m.ok({
    type: "create_element", elementId: id, kind: "wall", levelId: "L1", placement: { kind: "line", start, end },
    size: roof ? { thicknessMm: THICK } : { thicknessMm: THICK, heightMm: HEIGHT },
    ...(roof ? { topSurface: { to: "roof", elementId: roof } } : {}),
  });
}
function sleeve(m: Log, id: string, s: number, sill: number, size = 203): void {
  m.ok({ type: "create_hosted", elementId: id, kind: "opening", openingType: "opening", hostId: "w", s, side: 1, size: { widthMm: size, heightMm: size }, values: { "opening.shape": "round", "opening.sill_mm": sill } });
}
const door = (m: Log, s: number) => m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s, side: 1, size: { widthMm: 900, heightMm: 2100 } });

function wallOf(model: ModelState): Wall {
  const el: BimElement | undefined = model.elements.w;
  if (el?.kind !== "wall") throw new Error("no wall");
  return el;
}

function drawn(model: ModelState): Solid {
  const [solid, ...rest] = elementSolids(wallOf(model), undefined, model);
  if (!solid?.mesh || rest.length > 0) throw new Error("expected one mesh");
  return solid;
}

/** The kernel's blocks as they were drawn, each with all its sides: what volume and exports are read from. */
function blocksOf(model: ModelState): Solid {
  const el = wallOf(model);
  const solid = prismsSolid(el.id, el.version, "wall", hostSolidBlocks(model.elements, el, el.height, wallBodyProfile(el)) ?? []);
  if (!solid) throw new Error("no blocks");
  return solid;
}

/** Triangles in model mm: along x, along y, up. */
function triangles(s: Solid): Triangle[] {
  const { positions, indices } = s.mesh ?? { positions: new Float32Array(), indices: new Uint32Array() };
  const at = (i: number): Point => [(positions[i * 3]! + s.center[0]) / MM, -(positions[i * 3 + 2]! + s.center[2]) / MM, (positions[i * 3 + 1]! + s.center[1]) / MM];
  return Array.from({ length: indices.length / 3 }, (_, t) => [at(indices[t * 3]!), at(indices[t * 3 + 1]!), at(indices[t * 3 + 2]!)]);
}

const volume = (s: Solid): number =>
  triangles(s).reduce((sum, [a, b, c]) => sum + a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]), 0) / 6;

const key = (p: Point) => p.map((v) => Math.round(v * 10)).join(",");

/** Edges no other triangle runs the opposite way: a gap in the body, or a side left inside it. */
function openEdges(s: Solid): number {
  const edges = new Map<string, number>();
  for (const t of triangles(s)) {
    t.forEach((p, i) => {
      const [a, b] = [key(p), key(t[(i + 1) % 3]!)];
      if (a === b) return;
      const [name, way] = a < b ? [`${a}|${b}`, 1] : [`${b}|${a}`, -1];
      edges.set(name, (edges.get(name) ?? 0) + way);
    });
  }
  return [...edges.values()].filter((n) => n !== 0).length;
}

/** Pairs of triangles that lie on one another facing opposite ways: the two sides where blocks touch. */
function buried(s: Solid): number {
  const facing = new Map<string, number>();
  for (const [a, b, c] of triangles(s)) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const, v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]] as const;
    const upright = Math.abs(n[2]) < 1 && Math.abs(n[0]) > Math.abs(n[1]);
    // Sides across a wall that runs along x. The jambs of an opening face each other from different places.
    if (upright) facing.set(`${Math.round(a[0] * 10)}|${n[0] > 0}`, (facing.get(`${Math.round(a[0] * 10)}|${n[0] > 0}`) ?? 0) + 1);
  }
  let pairs = 0;
  for (const [side, count] of facing) if (side.endsWith("true")) pairs += Math.min(count, facing.get(side.replace("true", "false")) ?? 0);
  return pairs;
}

/** Upright sides across the wall, within the sleeve's width, taller than the sleeve: the edges of slices. */
function tallSlices(s: Solid, centre: number, size: number): number {
  return triangles(s).filter((t) => {
    const xs = t.map((p) => p[0]), zs = t.map((p) => p[2]);
    const across = Math.max(...xs) - Math.min(...xs) < 0.1;
    return across && Math.abs(xs[0]! - centre) < size / 2 + 1 && Math.max(...zs) - Math.min(...zs) > size + 1;
  }).length;
}

const straight = (build: (m: Log) => void): ModelState => {
  const m = twoLevels("one-body");
  wall(m, "w", { x: 0, y: 0 }, { x: 6000, y: 0 });
  build(m);
  return m.head;
};

const besideADoor = () => straight((m) => { door(m, 1500); sleeve(m, "s1", 3000, 2600); });
const cases: ReadonlyArray<readonly [string, () => ModelState]> = [
  ["a lone sleeve", () => straight((m) => sleeve(m, "s1", 3000, 1400))],
  ["a sleeve beside a door", besideADoor],
  ["a sleeve over a door", () => straight((m) => { door(m, 3000); sleeve(m, "s1", 3000, 2500); })],
  ["sleeves over and beside each other", () => straight((m) => {
    door(m, 1000);
    [[2500, 500], [2500, 1500], [3400, 1500], [4300, 1100], [4300, 2400], [5000, 1200]].forEach(([s, sill], i) => sleeve(m, `s${i}`, s!, sill!));
  })],
  ["a sleeve in a wall mitred at both ends", () => straight((m) => {
    wall(m, "a", { x: 0, y: 0 }, { x: 0, y: 4000 });
    wall(m, "b", { x: 6000, y: 0 }, { x: 6000, y: 4000 });
    sleeve(m, "s1", 3000, 1400);
  })],
  ["a sleeve and a door under a gable", () => {
    const m = twoLevels("one-body-gable");
    const outline = [{ x: -300, y: -4000 }, { x: 6300, y: -4000 }, { x: 6300, y: 4000 }, { x: -300, y: 4000 }];
    m.ok({ type: "create_element", elementId: "roof", kind: "architecture.roof", levelId: "L2", placement: { kind: "area", outline }, values: { "architecture.roof_form": "gable", "architecture.slope_rise": 0.25, "architecture.slope_direction_deg": 0 } });
    wall(m, "w", { x: 0, y: 0 }, { x: 6000, y: 0 }, "roof");
    door(m, 1500);
    sleeve(m, "s1", 3900, 2600);
    return m.head;
  }],
];

describe("a cut wall is drawn as one body", () => {
  it("the kernel's blocks round a sleeve have buried sides the full height of the wall", () => {
    const blocks = blocksOf(besideADoor());
    expect(buried(blocks)).toBeGreaterThan(100);
    expect(tallSlices(blocks, 3000, 203)).toBeGreaterThan(100);
  });

  it.each(cases)("%s: closed, nothing inside, same volume, fewer triangles", (_name, build) => {
    const model = build();
    const solid = drawn(model), blocks = blocksOf(model);
    expect(buried(solid)).toBe(0);
    expect(openEdges(solid)).toBe(0);
    expect(volume(solid) / volume(blocks)).toBeCloseTo(1, 6);
    expect(triangles(solid).length).toBeLessThan(triangles(blocks).length / 2);
    solid.size.forEach((v, i) => expect(v).toBeCloseTo(blocks.size[i]!, 6));
    solid.center.forEach((v, i) => expect(v).toBeCloseTo(blocks.center[i]!, 6));
  });

  it("no slice round the sleeve is taller than the sleeve", () => {
    expect(tallSlices(drawn(besideADoor()), 3000, 203)).toBe(0);
  });

  it("a wall with a recess keeps it beside a door and a sleeve", () => {
    const model = besideADoor(), whole = drawn(model);
    // 1.0 × 1.5 m and 120 mm deep, clear of both openings. No command cuts one yet, so the wall is given it.
    const cuts = [{ id: "r", kind: "recess", face: "left", fromMm: 4000, toMm: 5000, bottomMm: 600, topMm: 2100, depthMm: 120 }] as const;
    const recessed: ModelState = { ...model, elements: { ...model.elements, w: { ...wallOf(model), cuts } } };
    expect((volume(whole) - volume(drawn(recessed))) / 1e9).toBeCloseTo(1.0 * 1.5 * 0.12, 6);
  });

  it("holds the volume worked out by hand", () => {
    // 6.0 × 3.0 m less a 0.9 × 2.1 m door and the 64 sides round a 203 mm circle, 200 mm thick.
    const circle = 64 * 0.1015 ** 2 * Math.tan(Math.PI / 64);
    expect(volume(drawn(besideADoor())) / 1e9).toBeCloseTo((18 - 1.89 - circle) * 0.2, 6);
  });
});
