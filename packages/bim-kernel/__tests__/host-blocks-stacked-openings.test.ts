/**
 * @jest-environment node
 *
 * A wall's body is cut by all of its openings together. Openings over the
 * same stretch of wall (a door with a window over it, a stack of three
 * windows, two that overlap along the wall only partly) each get their hole,
 * on a wall standing on its level (the flat blocks) and on a raised wall
 * (the blocks built from its body profile). Walls whose openings don't
 * overlap along them are built exactly as before.
 *
 * Fails on the old code: the body was cut one opening at a time, so the
 * block over a door's head filled the window above it and the block under a
 * window's sill filled the door below it.
 */
import { OPENING_SILL_KEY, asElementId, hostSolidBlocks, hostVoidsOf, rectangularHostCutter, type BimElement, type ElementId, type HostBlock, type ModelState, type Opening, type Wall } from "../src";
import { elementSolid } from "../src/drawing/solids";
import { wallBodyProfile } from "../src/placement/surface-bind";
import { element, twoLevels } from "./a13a-fixtures";

const W = asElementId("w");
const H = 3000;
const L = 6000;

/** An opening `width` × `height` centred `offset` along the wall, its sill `sill` above the wall's base. */
interface Hole {
  readonly id: string;
  readonly type: "door" | "window";
  readonly offset: number;
  readonly width: number;
  readonly height: number;
  readonly sill: number;
}

/**
 * A wall 6000 long and 3000 tall on Level 1, raised `baseOffsetMm`, with these openings. The openings are written
 * straight into the record: the command refuses a second opening over the same stretch, an import doesn't.
 */
function wallWith(holes: readonly Hole[], baseOffsetMm = 0): ModelState {
  const m = twoLevels("stacked");
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", ...(baseOffsetMm ? { baseOffsetMm } : {}), size: { thicknessMm: 200, heightMm: H }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: L, y: 0 } } });
  m.ok({ type: "create_hosted", elementId: "seed", kind: "opening", openingType: "window", mark: "S", hostId: "w", s: 3000, side: 1, size: { widthMm: 900, heightMm: 900 } });
  const seed = element(m.head, "seed") as Opening;
  const elements: Record<string, BimElement> = { ...m.head.elements };
  delete elements.seed;
  for (const h of holes) {
    elements[h.id] = { ...seed, id: h.id as ElementId, openingType: h.type, mark: h.id, offset: h.offset, width: h.width, height: h.height, position: { x: h.offset, y: 0 }, values: { [OPENING_SILL_KEY]: h.sill } };
  }
  return { ...m.head, elements };
}

/** The blocks hostSolidBlocks builds, as [along from, along to, bottom, top] above the wall's level (no joins: the outline is the wall's own rectangle). */
function blocks(model: ModelState): Array<[number, number, number, number]> {
  const wall = element(model, W) as Wall;
  const out: HostBlock[] = hostSolidBlocks(model.elements, wall, wall.height, wallBodyProfile(wall)) ?? [];
  const r = (n: number) => Math.round(n * 1000) / 1000 + 0;
  return out.map((b) => {
    expect(b.tilt0).toBeUndefined();
    expect(b.tilt1).toBeUndefined();
    const xs = b.outline.map((p) => Math.min(L, Math.max(0, p.x)));
    return [r(Math.min(...xs)), r(Math.max(...xs)), r(b.z0), r(b.z1)];
  });
}

/** Wall body area in elevation (mm²) of blocks, and whether any block covers part of a hole. */
function check(model: ModelState, holes: readonly Hole[], base = 0) {
  const got = blocks(model);
  const area = got.reduce((s, [a, b, z0, z1]) => s + (b - a) * (z1 - z0), 0);
  const inHole = got.filter(([a, b, z0, z1]) => holes.some((h) => {
    const ha = h.offset - h.width / 2;
    const hb = h.offset + h.width / 2;
    const lo = base + h.sill;
    const hi = Math.min(base + H, base + h.sill + h.height);
    return Math.min(b, hb) - Math.max(a, ha) > 1e-6 && Math.min(z1, hi) - Math.max(z0, lo) > 1e-6;
  }));
  return { got, area, inHole };
}

/** The wall's elevation area less the holes', counting a stretch two holes share once (sampled on a 1 mm grid along and 0.5 mm up). */
function openArea(holes: readonly Hole[]): number {
  let open = 0;
  for (let x = 0.5; x < L; x += 1) {
    const over = holes.filter((h) => Math.abs(x - h.offset) < h.width / 2).map((h) => [h.sill, Math.min(H, h.sill + h.height)] as const).sort((p, q) => p[0] - q[0]);
    let top = -Infinity;
    for (const [lo, hi] of over) {
      if (hi <= top) continue;
      open += hi - Math.max(lo, top);
      top = hi;
    }
  }
  return L * H - open;
}

const doorUnderWindow: Hole[] = [
  { id: "d", type: "door", offset: 2000, width: 900, height: 2100, sill: 0 },
  { id: "win", type: "window", offset: 2000, width: 900, height: 600, sill: 2300 },
];
const stackOfThree: Hole[] = [
  { id: "w1", type: "window", offset: 3000, width: 800, height: 760, sill: 100 },
  { id: "w2", type: "window", offset: 3000, width: 800, height: 760, sill: 925.5 },
  { id: "w3", type: "window", offset: 3000, width: 800, height: 760, sill: 1751 },
];
const partly: Hole[] = [
  { id: "d", type: "door", offset: 1450, width: 900, height: 2100, sill: 0 },
  { id: "win", type: "window", offset: 2000, width: 1200, height: 600, sill: 2300 },
  { id: "w2", type: "window", offset: 4500, width: 1000, height: 1200, sill: 900 },
];

describe("a wall's body is cut by all its openings together", () => {
  it.each([
    ["a door with a window over it", doorUnderWindow],
    ["a stack of three windows", stackOfThree],
    ["a door and a window that overlap along the wall only partly, beside a window of its own", partly],
  ])("%s: every hole is open and the rest of the wall is body (on its level)", (_name, holes) => {
    const { area, inHole } = check(wallWith(holes), holes);
    expect(inHole).toEqual([]);
    expect(area).toBeCloseTo(openArea(holes), 0);
  });

  it.each([
    ["a door with a window over it", doorUnderWindow],
    ["a stack of three windows", stackOfThree],
    ["a door and a window that overlap along the wall only partly, beside a window of its own", partly],
  ])("%s: the same on a wall raised 600 mm (blocks from its body profile)", (_name, holes) => {
    const model = wallWith(holes, 600);
    expect(wallBodyProfile(element(model, W))).not.toBeNull();
    const { area, inHole } = check(model, holes, 600);
    expect(inHole).toEqual([]);
    expect(area).toBeCloseTo(openArea(holes), 0);
    // Nothing under the raised base or over its top.
    for (const [, , z0, z1] of blocks(model)) expect([z0 >= 600 - 1e-6, z1 <= 3600 + 1e-6]).toEqual([true, true]);
  });

  it("the stack of three is body under, between and over the windows, and nothing else over that stretch", () => {
    expect(blocks(wallWith(stackOfThree))).toEqual([
      [0, 2600, 0, 3000],
      [2600, 3400, 0, 100],
      [2600, 3400, 860, 925.5],
      [2600, 3400, 1685.5, 1751],
      [2600, 3400, 2511, 3000],
      [3400, 6000, 0, 3000],
    ]);
  });

  it("openings that don't share a stretch are cut as before: full height between them, under each sill and over each head", () => {
    const apart: Hole[] = [
      { id: "d", type: "door", offset: 1500, width: 900, height: 2100, sill: 0 },
      { id: "win", type: "window", offset: 4000, width: 1200, height: 1200, sill: 900 },
    ];
    expect(blocks(wallWith(apart))).toEqual([
      [0, 1050, 0, 3000],
      [1050, 1950, 2100, 3000],
      [1950, 3400, 0, 3000],
      [3400, 4600, 0, 900],
      [3400, 4600, 2100, 3000],
      [4600, 6000, 0, 3000],
    ]);
    // The 3D body reads the same blocks.
    const model = wallWith(apart);
    const solid = elementSolid(model, element(model, W), 0);
    expect(solid?.pieces.length).toBe(6);
  });

  it("create_hosted natively allows vertically stacked openings (transom above door, 3-window stack) and still refuses 2D overlaps", () => {
    const m = twoLevels("native-stacked");
    m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: H }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: L, y: 0 } } });
    // Door [0, 2100] + transom window [2300, 2900] on the exact same horizontal stretch
    m.ok({ type: "create_hosted", elementId: "d1", kind: "opening", openingType: "door", mark: "D1", hostId: "w", s: 1500, side: 1, size: { widthMm: 900, heightMm: 2100 } });
    m.ok({ type: "create_hosted", elementId: "t1", kind: "opening", openingType: "window", mark: "T1", hostId: "w", s: 1500, side: 1, size: { widthMm: 900, heightMm: 600 }, values: { [OPENING_SILL_KEY]: 2300 } });
    // Stack of three windows via native commands
    m.ok({ type: "create_hosted", elementId: "s1", kind: "opening", openingType: "window", mark: "W1", hostId: "w", s: 4000, side: 1, size: { widthMm: 800, heightMm: 760 }, values: { [OPENING_SILL_KEY]: 100 } });
    m.ok({ type: "create_hosted", elementId: "s2", kind: "opening", openingType: "window", mark: "W2", hostId: "w", s: 4000, side: 1, size: { widthMm: 800, heightMm: 760 }, values: { [OPENING_SILL_KEY]: 925.5 } });
    m.ok({ type: "create_hosted", elementId: "s3", kind: "opening", openingType: "window", mark: "W3", hostId: "w", s: 4000, side: 1, size: { widthMm: 800, heightMm: 760 }, values: { [OPENING_SILL_KEY]: 1751 } });
    // Overlapping BOTH horizontally and vertically is still refused
    const clash = m.submit({ type: "create_hosted", elementId: "bad", kind: "opening", openingType: "window", mark: "BAD", hostId: "w", s: 1500, side: 1, size: { widthMm: 900, heightMm: 900 }, values: { [OPENING_SILL_KEY]: 1500 } });
    expect(clash.ok).toBe(false);
    if (!clash.ok) expect(clash.message).toMatch(/overlap/i);

    const holes: Hole[] = [
      { id: "d1", type: "door", offset: 1500, width: 900, height: 2100, sill: 0 },
      { id: "t1", type: "window", offset: 1500, width: 900, height: 600, sill: 2300 },
      { id: "s1", type: "window", offset: 4000, width: 800, height: 760, sill: 100 },
      { id: "s2", type: "window", offset: 4000, width: 800, height: 760, sill: 925.5 },
      { id: "s3", type: "window", offset: 4000, width: 800, height: 760, sill: 1751 },
    ];
    const { area, inHole } = check(m.head, holes);
    expect(inHole).toEqual([]);
    expect(area).toBeCloseTo(openArea(holes), 0);
  });
});

it("cuts narrow strips once through overlapping imported openings, in either record order", () => {
  const model = wallWith([
    { id: "a", type: "door", offset: 1500, width: 1000, sill: 0, height: 2100 },
    { id: "b", type: "door", offset: 2200, width: 1000, sill: 200, height: 2200 },
  ]);
  const voids = hostVoidsOf(model.elements, "w");
  for (const order of [voids, [...voids].reverse()]) {
    const cut = rectangularHostCutter(order);
    const ranges: number[][] = [];
    const record = (...span: number[]) => ranges.push(span);
    cut(1800, 1900, 0, 3000, record);
    cut(2650, 2750, 0, 70, record);
    cut(1600, 2050, 1000, 1100, record);
    expect(ranges).toEqual([[1800, 1900, 2400, 3000], [2650, 2750, 0, 70]]);
  }
});
