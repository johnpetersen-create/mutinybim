/**
 * @jest-environment node
 *
 * Clash checks read the recesses cut into a wall (issue #2365): what stands in one is clear of the wall, and what hits
 * the wall round or behind it still clashes. The walls are given theirs directly, some that the command would refuse.
 */
import { CLASS_POINT, CLASS_SOLIDS_POINT, hostVoidsOf, wallCutsOf, withUpgradePolicy, type BimElement, type ClassSolidPart, type Command, type PartTypeDefinition, type Wall, type WallCut, type WallRecess } from "@permitzip/bim-kernel";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { boxConvex, elementShape, measurePair, type Convex } from "../src";
import { config, engineFor, FT, linkedBuilding, Model, ROOF_ELEVATION, SUPPLY } from "./fixtures";

const recess = (over: Partial<WallRecess> = {}): WallRecess => ({ id: "r", kind: "recess", face: "left", fromMm: 2000, toMm: 3000, bottomMm: 500, topMm: 2000, depthMm: 100, ...over });

/** An 8 m wall along x, 200 thick and 3000 high; its left face is at y = 100. */
function wallWith(cuts: readonly WallCut[], over: Partial<Wall> = {}, end = { x: 8000, y: 0 }, levelId = "lvl-1"): Model {
  const m = new Model();
  withUpgradePolicy(() => true, () => m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId, size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end } }));
  cut(m, cuts, over);
  return m;
}
function cut(m: Model, cuts: readonly WallCut[], over: Partial<Wall> = {}): void {
  const wall = m.head.elements.w as Wall;
  m.put({ ...wall, ...over, ...(cuts.length ? { cuts } : {}) } as BimElement);
}
const box = (size: readonly [number, number, number]): PartTypeDefinition => ({
  familyName: "Box", typeName: size.join("x"), category: "equipment", hosting: "floor", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
  geometry: [{ kind: "box", center: [0, 0, size[2] / 2], size: [...size] }], symbol: [{ kind: "rect", center: [0, 0], size: [size[0], size[1]] }], source: { kind: "script" },
} as unknown as PartTypeDefinition);
/** A box part, its middle in plan at (x, y) and its foot at z. */
function part(m: Model, size: readonly [number, number, number], x: number, y: number, z: number): Model {
  withUpgradePolicy(() => true, () => m.ok({ type: "place_part", partId: "p", typeId: "box", partType: box(size), levelId: "lvl-1", position: { x, y }, offsetMm: z, mark: "P" }));
  return m;
}
function pipe(m: Model, points: readonly { readonly x: number; readonly y: number }[], z: number, side = 50): Model {
  m.ok({ type: "route_run", idPrefix: "d", levelId: "lvl-1", domain: "duct", size: { shape: "rect", width: side, height: side }, elevationMm: z, system: SUPPLY, points: [...points] });
  return m;
}
const findings = (m: Model, rule: string) => engineFor(m.head).check({ config: config({ ruleset: "issue" }) }).filter((f) => f.rule === rule);
const hard = (m: Model): string[] => findings(m, "clash-hard").map((f) => [...f.elementIds].sort().join("+"));

const holds = (c: Convex, p: { x: number; y: number; z: number }, by: number): boolean => c.normals.every((n) => {
  let lo = Infinity, hi = -Infinity;
  for (const q of c.points) { const d = q.x * n.x + q.y * n.y + q.z * n.z; lo = Math.min(lo, d); hi = Math.max(hi, d); }
  const d = p.x * n.x + p.y * n.y + p.z * n.z;
  return d >= lo - by && d <= hi + by;
});

describe("the solid a clash check tests", () => {
  it("covers all the wall that is left, and reaches into a recess only where what is left is thin", () => {
    let seed = 5;
    const rnd = (a: number, b: number) => { seed = (seed * 16807) % 2147483647; return a + (seed / 2147483647) * (b - a); };
    let inside = 0, open = 0, reached = 0;
    for (let k = 0; k < 60; k++) {
      const cuts = Array.from({ length: 1 + (k % 7) }, (_, i) => {
        const fromMm = rnd(-300, 7000), bottomMm = rnd(-300, 2600);
        return recess({ id: `r${i}`, face: rnd(0, 1) < 0.6 ? "left" : "right", fromMm, toMm: fromMm + rnd(20, 2500), bottomMm, topMm: bottomMm + rnd(20, 1800), depthMm: rnd(5, 130) });
      });
      const slope = k % 3 === 0 ? { bodyProfile: [{ atMm: 0, baseMm: rnd(-300, 200), topMm: 2600 }, { atMm: 3500, baseMm: 0, topMm: 3400 }, { atMm: 8000, baseMm: rnd(-200, 300), topMm: 2900 }] } : {};
      const angle = rnd(0, 6.28);
      const m = wallWith(cuts, slope, { x: 8000 * Math.cos(angle), y: 8000 * Math.sin(angle) });
      const w = m.head.elements.w as Wall;
      const shape = elementShape(m.head.elements, w, () => 0);
      const whole = elementShape(m.head.elements, { ...w, cuts: undefined } as unknown as Wall, () => 0);
      if (!shape || !whole) throw new Error("no shape");
      expect(shape.box).toEqual(whole.box);
      const pieces = shape.pieces(), before = whole.pieces();
      const { recesses } = wallCutsOf(m.head.elements, w);
      for (let i = 0; i < 400; i++) {
        const s = rnd(0, 8000), d = rnd(-100, 100), z = rnd(-300, 3400);
        const p = { x: s * Math.cos(angle) - d * Math.sin(angle), y: s * Math.sin(angle) + d * Math.cos(angle), z };
        const inWall = before.some((c) => holds(c, p, -0.01));
        const taken = (by: number) => recesses.some((r) => s > r.a + by && s < r.b - by && z > r.footMm + r.lo + by && z < r.footMm + r.hi - by && r.side * d > 100 - r.depthMm + by);
        const solid = pieces.some((c) => holds(c, p, 0.01));
        if (inWall && !taken(0)) { inside++; expect(solid).toBe(true); }
        if (taken(0.05)) { open++; if (solid) reached++; }
        if (!before.some((c) => holds(c, p, 0.02))) expect(solid).toBe(false);
      }
    }
    expect(inside).toBeGreaterThan(5000);
    expect(open).toBeGreaterThan(1000);
    expect(reached / open).toBeLessThan(0.02);
  });

  it("is the same record of solids as before for a wall with no recess to cut", () => {
    const whole = elementShape(wallWith([]).head.elements, wallWith([]).head.elements.w!, () => 0)!.pieces();
    for (const m of [wallWith([recess({ depthMm: 198 })]), wallWith([{ id: "x", kind: "groove" } as unknown as WallCut])]) {
      expect(elementShape(m.head.elements, m.head.elements.w!, () => 0)!.pieces()).toEqual(whole);
    }
  });

  it("counts the recesses it has no room for as wall", () => {
    // Staggered on both faces, 64 recesses leave thousands of overlapping solids.
    const cuts = Array.from({ length: 64 }, (_, i) => recess({ id: `r${i}`, face: i % 2 ? "left" : "right", fromMm: 100 + i * 60, toMm: 160 + i * 97, bottomMm: 40 + ((i * 37) % 61) * 40, topMm: 120 + ((i * 37) % 61) * 40, depthMm: 20 + i }));
    const m = wallWith(cuts);
    const pieces = elementShape(m.head.elements, m.head.elements.w!, () => 0)!.pieces();
    expect(pieces.length).toBeLessThanOrEqual(256);
    expect(pieces.length).toBeGreaterThan(20);
  });
});

describe("what stands in a recess", () => {
  it("is clear of the wall, and clashed before", () => {
    const cabinet = [900, 90, 1400] as const;
    expect(hard(part(wallWith([]), cabinet, 2500, 55, 550))).toEqual(["p+w"]);
    expect(hard(part(wallWith([recess()]), cabinet, 2500, 55, 550))).toEqual([]);
    expect(hard(pipe(wallWith([recess({ fromMm: 0, toMm: 8000 })]), [{ x: 500, y: 60 }, { x: 7500, y: 60 }], 1000))).toEqual([]);
  });

  it("isn't cast into the wall: a plate cast in has to stand in what is left of it", () => {
    const plate = (thick: number, y: number) => {
      const m = part(wallWith([recess()]), [300, thick, 300], 2500, y, 700);
      m.ok({ type: "set_cast_in", partIds: ["p"], hostId: "w" });
      return [...hard(m), ...findings(m, "cast-in-host").map((f) => f.message)];
    };
    expect(plate(40, -50)).toEqual([]);
    expect(plate(40, 50)).toEqual([expect.stringContaining("none of it stands in it")]);
    // Half in the wall behind the recess, 30 mm out into it.
    expect(plate(60, 0)).toEqual([expect.stringMatching(/stands .+ out of/)]);
  });

  it("is clear on another level too, at that level's height", () => {
    const m = wallWith([recess()], {}, undefined, "lvl-roof");
    expect(hard(part(m, [900, 90, 1400], 2500, 55, ROOF_ELEVATION + 550))).toEqual([]);
    expect(hard(part(wallWith([recess()], {}, undefined, "lvl-roof"), [900, 90, 1400], 2500, 55, ROOF_ELEVATION + 100))).toEqual(["p+w"]);
  });

  it.each([
    ["is too wide", [1100, 90, 1400], 2500, 55, 550],
    ["is too tall", [900, 90, 1600], 2500, 55, 550],
    ["goes too deep", [900, 130, 1400], 2500, 35, 550],
    ["stands beside it", [500, 90, 1000], 3200, 55, 600],
    ["stands in the other face", [900, 90, 1400], 2500, -55, 550],
  ] as const)("clashes when it %s", (_why, size, x, y, z) => {
    expect(hard(part(wallWith([recess()]), size, x, y, z))).toEqual(["p+w"]);
  });

  it("clashes when a run goes on from the recess into the wall, along it or through its back", () => {
    expect(hard(pipe(wallWith([recess()]), [{ x: 2500, y: 60 }, { x: 5000, y: 60 }], 1000))).toEqual(["d-s1+w"]);
    expect(hard(pipe(wallWith([recess()]), [{ x: 2500, y: 900 }, { x: 2500, y: -900 }], 1000))).toEqual(["d-s1+w"]);
    expect(hard(pipe(wallWith([recess()]), [{ x: 2500, y: 900 }, { x: 2500, y: 30 }], 1000))).toEqual([]);
  });

  it("clashes through the few millimetres of wall left behind a deep recess or between two", () => {
    const thin = [recess({ depthMm: 194 })];
    expect(hard(pipe(wallWith(thin), [{ x: 2500, y: 900 }, { x: 2500, y: -900 }], 1000))).toEqual(["d-s1+w"]);
    expect(hard(part(wallWith(thin), [900, 190, 1400], 2500, 4, 550))).toEqual([]);
    const pier = [recess(), recess({ id: "q", fromMm: 3006, toMm: 4000 })];
    expect(hard(pipe(wallWith(pier), [{ x: 2100, y: 60 }, { x: 3900, y: 60 }], 1000))).toEqual(["d-s1+w"]);
  });

  it("meets every pipe that goes straight through, wherever recesses meet, and never reaches out of the wall", () => {
    let seed = 3;
    const rnd = (a: number, b: number) => { seed = (seed * 16807) % 2147483647; return a + (seed / 2147483647) * (b - a); };
    const between = [0, 0, 0.05, 3, 6, 12, 13, -8];
    const gap = () => between[Math.floor(rnd(0, between.length))]!;
    for (let k = 0; k < 150; k++) {
      // Four round one corner, some left out, each in either face: any recess always leaves wall behind it.
      const at = [2000, rnd(2200, 2700), 3000], up = [500, rnd(900, 1500), 2000];
      const cuts = [0, 1, 2, 3].filter(() => rnd(0, 1) < 0.85).map((n) => {
        const i = n % 2, j = n > 1 ? 1 : 0;
        return recess({ id: `r${n}`, face: rnd(0, 1) < 0.5 ? "left" : "right", fromMm: at[i]! + (i ? gap() : 0), toMm: at[i + 1]! - (i ? 0 : gap()), bottomMm: up[j]! + (j ? gap() : 0), topMm: up[j + 1]! - (j ? 0 : gap()), depthMm: rnd(60, 194) });
      });
      const m = wallWith(cuts);
      const pieces = elementShape(m.head.elements, m.head.elements.w!, () => 0)!.pieces();
      expect(Math.max(...pieces.flatMap((c) => c.points.map((q) => Math.abs(q.y))))).toBeLessThan(100 + 1e-6);
      for (let i = 0; i < 20; i++) {
        const d = rnd(12.8, 30), x = at[Math.floor(rnd(0, 3))]! + rnd(-20, 20), z = up[Math.floor(rnd(0, 3))]! + rnd(-20, 20);
        const got = measurePair(pieces, [boxConvex({ min: { x: x - d / 2, y: -900, z: z - d / 2 }, max: { x: x + d / 2, y: 900, z: z + d / 2 } })], 50);
        expect(got.kind === "overlap" && got.depthMm > 12.7).toBe(true);
      }
    }
  });

  it("still takes out a recess that adds nothing once a wall has as many solids as it may", () => {
    const many = Array.from({ length: 63 }, (_, i) => recess({ id: `r${i}`, face: i % 2 ? "left" : "right", fromMm: 100 + ((i * 37) % 63) * 90, toMm: 700 + ((i * 37) % 63) * 90 + i, bottomMm: 60 + ((i * 23) % 61) * 35, topMm: 300 + ((i * 23) % 61) * 35 + i, depthMm: 20 + i }));
    const m = wallWith([...many, recess({ id: "last", fromMm: 0, toMm: 8000, bottomMm: 0, topMm: 3000, depthMm: 40 })]);
    const pieces = elementShape(m.head.elements, m.head.elements.w!, () => 0)!.pieces();
    expect(pieces.length).toBeLessThanOrEqual(256);
    expect(Math.max(...pieces.flatMap((c) => c.points.map((q) => q.y)))).toBeCloseTo(60, 6);
  });

  it("clashes for a pipe through the seam where recesses in opposite faces meet, wherever it sits", () => {
    const pair = (between: number, left: number, right: number, up: boolean, corner = false): readonly WallCut[] => up
      ? [recess({ topMm: 1200, depthMm: left }), recess({ id: "q", face: "right", bottomMm: 1200 + between, depthMm: right })]
      : [recess({ depthMm: left }), recess({ id: "q", face: "right", fromMm: 3000 + between, toMm: 4000, depthMm: right, ...(corner ? { bottomMm: 2000 + between, topMm: 2800 } : {}) })];
    const solid = (cuts: readonly WallCut[]) => { const m = wallWith(cuts); return elementShape(m.head.elements, m.head.elements.w!, () => 0)!.pieces(); };
    const round = (x: number, z: number, d: number): Convex => boxConvex({ min: { x: x - d / 2, y: -900, z: z - d / 2 }, max: { x: x + d / 2, y: 900, z: z + d / 2 } });
    for (const [left, right] of [[120, 120], [100, 100], [150, 60], [120, 76]] as const) for (const between of [0, 0.05, 1, 3, 6, 9, 13]) for (const up of [false, true]) {
      const pieces = solid(pair(between, left, right, up));
      for (const d of [12.8, 16, 22, 50]) for (let off = -30; off <= 45; off += 1.5) {
        const got = measurePair(pieces, [up ? round(2500, 1200 + off, d) : round(3000 + off, 1000, d)], 50);
        expect(got.kind === "overlap" && got.depthMm > 12.7).toBe(true);
      }
    }
    const corner = solid(pair(0, 120, 120, false, true));
    for (let x = -20; x <= 20; x += 4) for (let z = -20; z <= 20; z += 4) {
      const got = measurePair(corner, [round(3000 + x, 2000 + z, 16)], 50);
      expect(got.kind === "overlap" && got.depthMm > 12.7).toBe(true);
    }
    expect(hard(pipe(wallWith(pair(0, 120, 120, false)), [{ x: 3000, y: 900 }, { x: 3000, y: -900 }], 1000, 22))).toEqual(["d-s1+w"]);
    // What fills such a recess, or two side by side in one face that a third meets from behind, is still clear.
    expect(hard(part(wallWith(pair(0, 120, 120, false)), [1000, 120, 1500], 2500, 40, 500))).toEqual([]);
    const beside = [recess({ depthMm: 120 }), recess({ id: "n", fromMm: 3000, toMm: 4000, depthMm: 120 }), recess({ id: "q", face: "right", bottomMm: 2000, topMm: 2800, fromMm: 2000, toMm: 4000, depthMm: 120 })];
    expect(hard(part(wallWith(beside), [2000, 120, 1500], 3000, 40, 500))).toEqual([]);
  });

  it("clashes through thin wall left at the wall's own edge, level or sloped, and stays clear of what fills the recess", () => {
    const solid = (cuts: readonly WallCut[], over: Partial<Wall> = {}) => { const m = wallWith(cuts, over); return elementShape(m.head.elements, m.head.elements.w!, () => 0)!.pieces(); };
    const block = (x0: number, x1: number, z0: number, z1: number, y0 = 35, y1 = 85): Convex => boxConvex({ min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y1, z: z1 } });
    const deep = (pieces: readonly Convex[], c: Convex): boolean => { const got = measurePair(pieces, [c], 50); return got.kind === "overlap" && got.depthMm > 12.7; };
    for (const left of [0.2, 1, 3, 6, 9, 12]) {
      expect(hard(pipe(wallWith([recess({ fromMm: 6000, toMm: 8000 - left })]), [{ x: 7500, y: 60 }, { x: 8500, y: 60 }], 1000))).toEqual(["d-s1+w"]);
      expect(hard(pipe(wallWith([recess({ fromMm: left })]), [{ x: 500, y: 60 }, { x: -500, y: 60 }], 1000))).toEqual(["d-s1+w"]);
      expect(deep(solid([recess({ topMm: 3000 - left })]), block(2475, 2525, 1000, 3500))).toBe(true);
      expect(deep(solid([recess({ bottomMm: left })]), block(2475, 2525, -500, 1000))).toBe(true);
      for (const deepMm of [100, 194]) {
        const all = solid([recess({ fromMm: left, toMm: 8000 - left, bottomMm: left, topMm: 3000 - left, depthMm: deepMm })]);
        expect(deep(all, block(left, 8000 - left, left, 3000 - left, 100 - deepMm, 150))).toBe(false);
      }
      // In a corner of the wall, up and along.
      const corner = solid([recess({ fromMm: 6000, toMm: 8000 - left, topMm: 3000 - left })]);
      expect(deep(corner, block(7960, 8010, 1000, 3500))).toBe(true);
      expect(deep(corner, block(7500, 8500, 2960, 3010))).toBe(true);
    }
    // The wall's top or foot falls 1.5 mm in a metre, so what is left is thin all along, and thinnest at one end.
    const fall = [{ atMm: 0, baseMm: 0, topMm: 3006 }, { atMm: 8000, baseMm: 12, topMm: 2994 }];
    for (const left of [4, 6, 9]) for (const x of [2030, 2500, 2970]) {
      const strips = solid([recess({ bottomMm: left, topMm: 3000 - left })], { bodyProfile: fall });
      expect([left, x, deep(strips, block(x - 25, x + 25, 1000, 3500)), deep(strips, block(x - 25, x + 25, -500, 1000))]).toEqual([left, x, true, true]);
      expect(deep(strips, block(2000, 3000, left + 3.75, 3000 - left + 3.75, 0, 100))).toBe(false);
    }
    // What is left over or under it runs out along a slope: 2, 7 and 45 degrees, down either way.
    for (const slope of [0.04, 0.12, 1]) for (const way of [1, -1]) {
      const over = { bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 9000 - way * 4000 * slope }, { atMm: 8000, baseMm: 0, topMm: 9000 + way * 4000 * slope }] };
      const under = { bodyProfile: [{ atMm: 0, baseMm: 4000 - way * 4000 * slope, topMm: 9000 }, { atMm: 8000, baseMm: 4000 + way * 4000 * slope, topMm: 9000 }] };
      const top = solid([recess({ fromMm: 2000, toMm: 6000, topMm: 9000 })], over), foot = solid([recess({ fromMm: 2000, toMm: 6000, bottomMm: 0, topMm: 900 })], under);
      for (const left of [2, 5, 9, 14, 30]) {
        const x = 4000 + (way * (left + 25 * slope)) / slope;
        if (x > 5970 || x < 2030) continue;
        expect([slope, way, left, deep(top, block(x - 25, x + 25, 8000, 12000))]).toEqual([slope, way, left, true]);
        const below = 8000 - x;
        expect([slope, way, left, deep(foot, block(below - 25, below + 25, 1000, 4800))]).toEqual([slope, way, left, true]);
      }
      expect(deep(top, block(4000 - way * 1950, 4000, 600, 9000, 0, 100))).toBe(false);
      expect(deep(foot, block(4000, 4000 + way * 1950, 4000, 4900, 0, 100))).toBe(false);
    }
  });

  it("clashes for a small pipe along the line where the wall behind a recess begins", () => {
    expect(hard(pipe(wallWith([recess()]), [{ x: 3500, y: 0 }, { x: 6000, y: 0 }], 1000, 14))).toEqual(["d-s1+w"]);
    expect(hard(pipe(wallWith([recess()]), [{ x: 500, y: 0 }, { x: 1500, y: 0 }], 1000, 14))).toEqual(["d-s1+w"]);
    // In line with each edge of the recess, before it, past it, under it and over it.
    for (const [x, z] of [[1500, 500], [1500, 2000], [3500, 500], [3500, 2000], [2000, 250], [3000, 250], [2000, 2500], [3000, 2500]] as const) {
      expect(hard(pipe(wallWith([recess()]), [{ x, y: 900 }, { x, y: 10 }], z, 14))).toEqual(["d-s1+w"]);
    }
  });

  it("measures the clearance to the wall as it is", () => {
    const near = pipe(wallWith([recess({ fromMm: 0, toMm: 8000, bottomMm: 0, topMm: 3000 })]), [{ x: 500, y: 60 }, { x: 7500, y: 60 }], 1000);
    expect(findings(near, "clash-soft").map((f) => f.message)).toEqual([expect.stringMatching(/ is 1\.378" from wall Wall /)]);
    const far = pipe(wallWith([recess({ fromMm: 0, toMm: 8000, bottomMm: 0, topMm: 3000 })]), [{ x: 500, y: 90 }, { x: 7500, y: 90 }], 1000);
    expect(findings(far, "clash-soft")).toEqual([]);
  });

  it("clashes again once the recess is gone, in the check after an edit too", () => {
    const m = part(wallWith([recess()]), [900, 90, 1400], 2500, 55, 550);
    const engine = engineFor(m.head);
    expect(engine.check({ config: config({ ruleset: "issue" }) }).filter((f) => f.rule === "clash-hard")).toEqual([]);
    const { cuts: _gone, ...wall } = m.head.elements.w as Wall;
    m.put(wall as BimElement);
    engine.advance(m.head, ["w"]);
    expect(engine.check({ config: config({ ruleset: "issue" }) }).filter((f) => f.rule === "clash-hard")).toHaveLength(1);
  });
});

describe("a device that declares its own pocket", () => {
  const device: PartTypeDefinition = {
    familyName: "Outlet", typeName: "Test", category: "electrical_device", hosting: "wall_face",
    typeParams: ["width", "height", "depth"].map((name) => ({ name: "wall_recess_" + name, label: name, kind: "length", unit: "mm" })),
    typeValues: { wall_recess_width: 60, wall_recess_height: 100, wall_recess_depth: 70 },
    instanceParams: [], connectors: [], tagFields: ["mark"],
    geometry: [{ kind: "box", center: [0, -35, 0], size: [60, 70, 100] }, { kind: "box", center: [0, 2, 0], size: [86, 4, 125] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [60, 70] }], source: { kind: "script" },
  } as unknown as PartTypeDefinition;
  const place = (cuts: readonly WallCut[], stationMm = 2500): Model => {
    const m = wallWith([]);
    withUpgradePolicy(() => true, () => m.ok({ type: "place_part", partId: "p", typeId: "dev", partType: device, levelId: "lvl-1", position: { x: stationMm, y: 0 }, offsetMm: 1000, mark: "P", host: { kind: "wall_face", elementId: "w", stationMm, side: 1, faceOffsetMm: 0 } }));
    cut(m, cuts);
    return m;
  };
  const seated = (cuts: readonly WallCut[]): string[] => hard(place(cuts));

  it("keeps its pocket beside a recess, and in front of one that leaves wall between them", () => {
    expect(seated([])).toEqual([]);
    expect(seated([recess({ fromMm: 3000, toMm: 3500 })])).toEqual([]);
    expect(seated([recess({ face: "right" })])).toEqual([]);
  });

  it("doesn't take the space out twice", () => {
    // 70 mm of pocket and 128 of recess would leave 2 mm of the 200.
    expect(seated([recess({ face: "right", depthMm: 128 })])).not.toEqual([]);
    // Over the edge of a recess in the same face, and in one shallower than the pocket.
    expect(seated([recess({ fromMm: 2500 })])).not.toEqual([]);
    expect(seated([recess({ depthMm: 40 })])).not.toEqual([]);
    expect(seated([recess()])).toEqual([]);
  });

  it("is told to check a linked copy of its wall also from inside a deeper recess", () => {
    const link = { ...linkedBuilding(), elements: [{ globalId: "copy", name: "Copy", ifcClass: "IFCWALL", kind: "wall" as const, storey: "Level 1", box: [0, -100, 0, 8000, 100, 3000] as const }] };
    const advice = (cuts: readonly WallCut[]) => {
      const m = place(cuts);
      return engineFor(m.head, [link]).check({ config: config({ ruleset: "issue", include_linked: true }) }).filter((f) => f.elementIds.includes("p") && f.linked?.length).map((f) => JSON.stringify(f.fix));
    };
    expect(advice([])).toEqual([expect.stringContaining("same partition")]);
    expect(advice([recess()])).toEqual(advice([]));
    expect(advice([recess({ depthMm: 40 })])).not.toEqual(advice([]));
  });
});

/** A door with a track, a block and a sloping block along the wall inside its body, and a trim that runs out of its face by 35 mm. */
const TRACKED = definePack({ id: "zzrc", name: "ZZ recessed track", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
  contribute(CLASS_POINT, [{ id: "zzrc.door", label: "Doors with a track along the wall (test)", parent: "arch.door", discipline: "architecture" }]),
  contribute(CLASS_SOLIDS_POINT, [{
    classId: "zzrc.door", label: "Track",
    solids(el, ctx) {
      if (el.kind !== "opening") return null;
      const x = hostVoidsOf(ctx.elements, el.hostId).find((v) => v.elementId === el.id)?.profile[0]?.x;
      if (x === undefined) return null;
      const looks = { sizeMm: 60, category: "equipment", role: "equipment" } as const;
      const at = (y: number, z: number, dx: number, dy: number, dz: number) => ({ outline: [{ x, y }, { x: x + dx, y }, { x: x + dx, y: y + dy }, { x, y: y + dy }], z0: ctx.floorMm + z, z1: ctx.floorMm + z + dz });
      return [
        { shape: { form: "run", a: { x, y: 60, z: ctx.floorMm + 2300 }, b: { x: x + 2500, y: 60, z: ctx.floorMm + 2300 }, size: { shape: "rect", width: 60, height: 60 }, ...looks } },
        { shape: { form: "run", a: { x, y: 60, z: ctx.floorMm + 2100 }, b: { x: x + 2500, y: 115, z: ctx.floorMm + 2100 }, size: { shape: "rect", width: 40, height: 40 }, ...looks } },
        { shape: { form: "prism", ...at(70, 2050, 2500, 60, 20), ...looks } },
        { shape: { form: "prism", ...at(30, 2500, 2500, 60, 60), ...looks } },
        { shape: { form: "prisms", blocks: [{ ...at(30, 2650, 2500, 60, 40), tilt1: { at: { x, y: 30 }, rise: { x: 0.01, y: 0 } } }], ...looks } },
      ] as unknown as ClassSolidPart[];
    },
  }]),
]);

describe("a door's body where its wall has a recess", () => {
  const building = (cuts: readonly WallCut[], z: number, toY = 60, side = 50) => withPackSet(PackSet.create([TRACKED]), () => {
    const m = wallWith([]);
    withUpgradePolicy(() => true, () => {
      m.ok({ type: "create_hosted", elementId: "d1", kind: "opening", openingType: "door", mark: "D1", hostId: "w", s: 3000, side: 1, size: { widthMm: 3 * FT, heightMm: 7 * FT } });
      m.ok({ type: "set_element_class", elementIds: ["d1"], classId: "zzrc.door" });
    });
    cut(m, cuts);
    const door = elementShape(m.head.elements, m.head.elements.d1!, () => 0);
    return { door, hits: hard(pipe(m, [{ x: 4200, y: 900 }, { x: 4200, y: toY }], z, side)) };
  });
  const high = recess({ fromMm: 4000, toMm: 4500, bottomMm: 2200, topMm: 2800, depthMm: 120 });

  it("is the wall's clash alone without one, as before, also with one elsewhere", () => {
    for (const cuts of [[], [recess({ fromMm: 6000, toMm: 7000 })], [recess({ fromMm: 3000 + 1.5 * FT + 50, toMm: 4000, bottomMm: 0, topMm: 2000 })]]) {
      const { door, hits } = building(cuts, 2300);
      expect(door).toBeNull();
      expect(hits).toEqual(["d-s1+w"]);
    }
  });

  it("clashes with a pipe in the recess, where the wall no longer does", () => {
    expect(building([high], 2300).hits).toEqual(["d-s1+d1"]);
    expect(building([high], 2530).hits).toEqual(["d-s1+d1"]);
    expect(building([high], 2680).hits).toEqual(["d-s1+d1"]);
    expect(building([high], 2415).hits).toEqual([]);
    // Where two recesses side by side meet.
    expect(building([{ ...high, toMm: 4200 }, { ...high, id: "q", fromMm: 4200 }], 2530, 60, 22).hits).toEqual(["d-s1+d1"]);
    // Where one stands on the other: across the track's block, half of it in each.
    for (const [z, side] of [[2530, 22], [2534, 14], [2526, 14]] as const) {
      expect(building([{ ...high, topMm: 2530 }, { ...high, id: "q", bottomMm: 2530 }], z, 60, side).hits).toEqual(["d-s1+d1"]);
    }
    // The track's middle is behind this one's back; its side stands in it.
    expect(building([{ ...high, depthMm: 25 }], 2300, 70).hits).toEqual(["d-s1+d1"]);
  });

  it("keeps the part of a bent track that stands in the recess, and none of a trim on solid wall", () => {
    const ROUND = definePack({ id: "zzrb", name: "ZZ bent track", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
      contribute(CLASS_POINT, [{ id: "zzrb.door", label: "Doors with a bent track (test)", parent: "arch.door", discipline: "architecture" }]),
      contribute(CLASS_SOLIDS_POINT, [{ classId: "zzrb.door", label: "Track", solids: () => [{ shape: { form: "swept_disk", category: "equipment", role: "equipment", paths: [
        { radiusMm: 30, pointsMm: [{ x: 3000, y: 60, z: 2300 }, { x: 4400, y: 60, z: 2300 }, { x: 4400, y: 60, z: 2700 }] },
        { radiusMm: 30, pointsMm: [{ x: 5000, y: 110, z: 2300 }, { x: 5500, y: 110, z: 2300 }] },
      ] } }] }]),
    ]);
    withPackSet(PackSet.create([ROUND]), () => {
      const m = wallWith([]);
      withUpgradePolicy(() => true, () => {
        m.ok({ type: "create_hosted", elementId: "d1", kind: "opening", openingType: "door", mark: "D1", hostId: "w", s: 3000, side: 1, size: { widthMm: 3 * FT, heightMm: 7 * FT } });
        m.ok({ type: "set_element_class", elementIds: ["d1"], classId: "zzrb.door" });
      });
      const body = () => elementShape(m.head.elements, m.head.elements.d1 as BimElement, () => 0);
      expect(body()).toBeNull();
      cut(m, [high]);
      // From where its side can reach the recess: 4000 less its radius.
      expect(body()?.box.min.x).toBeCloseTo(3970, 0);
      expect(body()?.box.max.x).toBeLessThan(4440);
      expect(hard(pipe(m, [{ x: 4200, y: 900 }, { x: 4200, y: 60 }], 2300, 50))).toEqual(["d-s1+d1"]);
    });
  });

  it.each(["type", "project material"])("reads the door again in a kept index when only the wall's %s changes", (what) => withPackSet(PackSet.create([TRACKED]), () => {
    const m = wallWith([]);
    // Solid, or a curtain or glazed wall, in which no recess is cut.
    const turn = (solid: boolean): string[] => {
      const before = m.head;
      if (what === "type") m.put({ id: "t", kind: "element_type", version: 1, authoredRev: {}, name: "T", forKinds: ["wall"], values: { "architecture.wall_function": solid ? "EXTERIOR" : "CURTAIN" } } as unknown as BimElement);
      else m.ok({ type: "save_catalog_entry", entry: { type: "material", id: "project.finish", name: "Finish", category: "finish", color: "#cccccc", pattern: solid ? "concrete" : "glass" } } as unknown as Command);
      return Object.keys(m.head.elements).filter((id) => m.head.elements[id] !== before.elements[id]);
    };
    turn(true);
    withUpgradePolicy(() => true, () => {
      m.ok({ type: "create_hosted", elementId: "d1", kind: "opening", openingType: "door", mark: "D1", hostId: "w", s: 3000, side: 1, size: { widthMm: 3 * FT, heightMm: 7 * FT } });
      m.ok({ type: "set_element_class", elementIds: ["d1"], classId: "zzrc.door" });
    });
    cut(m, [high], { ...(what === "type" ? { typeId: "t" as Wall["typeId"] } : { values: { "material.id": "project.finish" } }) } as Partial<Wall>);
    expect(hard(pipe(m, [{ x: 4200, y: 900 }, { x: 4200, y: 60 }], 2300, 50))).toEqual(["d-s1+d1"]);
    const engine = engineFor(m.head);
    const pairs = () => engine.check({ config: config({ ruleset: "coordination" }), onlyRules: ["clash-hard"] }).map((f) => [...f.elementIds].sort().join("+")).sort();
    expect(pairs()).toEqual(["d-s1+d1"]);
    for (const [solid, found] of [[false, ["d-s1+w"]], [true, ["d-s1+d1"]]] as const) {
      const ids = turn(solid);
      expect(ids).toHaveLength(1);
      engine.advance(m.head, ids);
      expect(pairs()).toEqual(found);
    }
  }));
});
