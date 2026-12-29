/**
 * @jest-environment node
 *
 * A wall can keep recesses: boxes cut part way into one face (issue #2365). Every drawing, body and quantity reads
 * them through `hosting/wall-cuts.ts`. No command writes one yet, so these walls are given theirs directly.
 */
import {
  buildViewScene, compareElementsToBase, cutWallReason, evaluateRoutingZones, hostElevation, hostSolidBlocks, hostVoidsOf, lineJoinsOf, paperToModel, playCopy, readCoreElement, throughModel, wallCutsOf,
  type BimElement, type ModelState, type RoutingZoneRule, type Vec2, type ViewElement, type Wall, type WallCut, type WallRecess,
} from "../src";
import { outlineEdges } from "../src/drawing/outline-edges";
import { resolveGraphicStyle } from "../src/drawing/graphic-style";
import { projectSolid, sectionProjector } from "../src/drawing/projection";
import { elementSolid } from "../src/drawing/solids";
import { tiltedZ } from "../src/geometry";
import { solidAcross } from "../src/hosting/wall-cuts";
import { lineJoinPlanGraphics } from "../src/joins/plan";
import { MATERIAL_POINT } from "../src/materials";
import { ORGANIZATION_PARTITION } from "../src/organization/model";
import { contribute, definePack, PackSet, withModelStatePacks, withPackSet } from "../src/packs";
import { sampleWallProfileMm, wallBaseAtMm, wallBodyProfile } from "../src/placement/wall-span";
import { measuredValue } from "../src/qto/measure";
import { twoLevels, type Log } from "./a13a-fixtures";

const LENGTH = 4000;
const HEIGHT = 2700;
const THICKNESS = 200;

const recess = (id: string, face: "left" | "right", along: readonly [number, number], up: readonly [number, number], depthMm: number): WallRecess =>
  ({ id, kind: "recess", face, fromMm: along[0], toMm: along[1], bottomMm: up[0], topMm: up[1], depthMm });
/** 1200 wide and 1500 high, 120 deep, in the left face. */
const NICHE = recess("niche", "left", [1000, 2200], [600, 2100], 120);

type Corner = "square" | "skew";
interface Fixture { readonly angle?: number; readonly cuts?: readonly WallCut[]; readonly corners?: Corner; readonly window?: boolean; readonly more?: Partial<Wall> }

function line(m: Log, id: string, start: Vec2, end: Vec2, thicknessMm = THICKNESS): void {
  m.ok({ type: "create_element", elementId: id, kind: "wall", levelId: "L1", placement: { kind: "line", start, end }, size: { thicknessMm, heightMm: HEIGHT } });
}

/** A wall running east from the origin (or turned by `angle`), so its left face looks north. */
function model({ angle = 0, cuts, corners, window, more }: Fixture = {}): ModelState & { readonly wall: Wall } {
  const m = twoLevels("wall-cuts");
  line(m, "w", { x: 0, y: 0 }, { x: LENGTH * Math.cos(angle), y: LENGTH * Math.sin(angle) });
  if (corners === "square") { line(m, "a", { x: 0, y: 0 }, { x: 0, y: 3000 }); line(m, "b", { x: LENGTH, y: 0 }, { x: LENGTH, y: 3000 }); }
  if (corners === "skew") { line(m, "a", { x: 0, y: 0 }, { x: -1500, y: 2600 }); line(m, "b", { x: LENGTH, y: 0 }, { x: LENGTH + 1500, y: -2600 }, 300); }
  if (window) m.ok({ type: "create_hosted", elementId: "o", kind: "opening", openingType: "opening", mark: "O", hostId: "w", s: 1600, side: 1, size: { widthMm: 1200, heightMm: 1500 }, values: { "opening.sill_mm": 600 } });
  const w = m.head.elements.w;
  if (w?.kind !== "wall") throw new Error("no wall");
  const wall: Wall = { ...w, ...more, ...(cuts ? { cuts } : {}) };
  return { ...m.head, elements: { ...m.head.elements, w: wall }, wall };
}

const cutsOf = (f: Fixture) => { const { elements, wall } = model(f); return wallCutsOf(elements, wall); };
const reasons = (cuts: readonly WallCut[]) => cutsOf({ cuts }).unfit.map((u) => u.reason);
/** Directions a wall can run in, none of them along an axis. */
const ANGLES = Array.from({ length: 40 }, (_, i) => 0.0123 + i * 0.1571);

const GABLE: Partial<Wall> = { bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 2000 }, { atMm: 1600, baseMm: 0, topMm: 2900 }, { atMm: LENGTH, baseMm: 0, topMm: 1900 }] };
const SLOPING_FOOT: Partial<Wall> = { bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 2700 }, { atMm: LENGTH, baseMm: 400, topMm: 3100 }] };

type Seg = readonly [number, number, number, number];
const flat = (v: number) => Math.round(v * 10) / 10 + 0;
const seg = (a: Vec2, b: Vec2): Seg => (a.x < b.x || (a.x === b.x && a.y <= b.y) ? [flat(a.x), flat(a.y), flat(b.x), flat(b.y)] : [flat(b.x), flat(b.y), flat(a.x), flat(a.y)]);

function plan(m: ModelState, cutMm?: number): { readonly fills: readonly (readonly Vec2[])[]; readonly lines: readonly Seg[] } {
  const w = m.elements.w as BimElement;
  const graphics = lineJoinPlanGraphics(w, { elements: m.elements, detail: "medium", scale: 50, ...(cutMm === undefined ? {} : { cutHeightMmOf: () => cutMm }) } as Parameters<typeof lineJoinPlanGraphics>[1]) ?? [];
  return {
    fills: graphics.flatMap((g) => (g.form === "polyline" ? [g.points] : [])),
    lines: graphics.flatMap((g) => (g.form === "line" ? [seg(g.a, g.b)] : [])),
  };
}

/** Every line a view prints of the wall, in model mm. A view 1 mm deep shows only what it cuts. */
function printed(m: ModelState, viewType: "elevation" | "section", start: Vec2, end: Vec2, depthMm = 8000, styled = false): Seg[] {
  const log = twoLevels("wall-cuts-view");
  log.head = { ...m, modelId: "wall-cuts-view" };
  log.ok({ type: "create_view", viewId: "v", name: "V", viewType, crop: { min: { x: 0, y: -300 }, max: { x: 6000, y: 3500 } }, props: { scale: 20, section: { start, end, direction: 1, depthMm } } });
  const w = m.elements.w as BimElement;
  const entry = (id: string, data: object) => ({ id, version: 1, authoredRev: {}, partition: ORGANIZATION_PARTITION, kind: "organization", entry: data }) as unknown as BimElement;
  const v = log.head.elements.v as ViewElement;
  const style = {
    white: entry("white", { type: "graphic_style", name: "White", fill: "opaque", cutPen: "heavy" }),
    set: entry("set", { type: "graphic_style_set", name: "Set", version: 1, bindings: [{ match: { classIds: ["struct.wall"] }, styleId: "white" }] }),
    v: { ...v, props: { ...v.props, graphicStyleSetId: "set" } },
  };
  const stored = { ...log.head, elements: { ...log.head.elements, w, ...(styled ? style : {}) } };
  return withModelStatePacks(stored, () => {
    // A style that matched nothing would draw as if there were none.
    expect(resolveGraphicStyle(stored, stored.elements.v as ViewElement, "w")?.styleId).toBe(styled ? "white" : undefined);
    const { scene, frame } = buildViewScene(stored, "v");
    return scene.primitives.flatMap((p) => (p.kind === "line" && !p.dash ? [seg(paperToModel(frame, p.a), paperToModel(frame, p.b))] : []));
  });
}

describe("which recesses are cut", () => {
  it("a wall with none gets the same empty answer, and its body is still a plain box", () => {
    const plain = model();
    expect(wallCutsOf(plain.elements, plain.wall)).toBe(cutsOf({ cuts: [] }));
    expect(hostSolidBlocks(plain.elements, plain.wall, HEIGHT)).toBeNull();
  });

  it("clips one that runs past the wall", () => {
    const { recesses, unfit } = cutsOf({ cuts: [recess("r", "right", [-500, 9000], [-100, 9000], 50)] });
    expect(recesses).toMatchObject([{ id: "r", side: -1, a: 0, b: LENGTH, lo: 0, hi: HEIGHT, depthMm: 50 }]);
    expect(unfit).toEqual([]);
  });

  it("keeps its height on a sloping foot when an end is clipped off", () => {
    const { recesses } = cutsOf({ cuts: [recess("r", "right", [2500, 5000], [600, 1500], 90)], more: SLOPING_FOOT });
    // Its middle, 3750 along, is stored; the foot there is at 375.
    expect(recesses.map((r) => [r.b, r.footMm + r.lo, r.footMm + r.hi])).toEqual([[LENGTH, 975, 1875]]);
  });

  it("runs to the end of a slanted wall, whose stored length is a hair off", () => {
    const [short, long] = [model({ angle: 0.5, cuts: [recess("r", "left", [0.0004, LENGTH - 0.0006], [0, HEIGHT], 100)] }), model({ angle: 0.5 })];
    const length = Math.hypot(long.wall.end.x - long.wall.start.x, long.wall.end.y - long.wall.start.y);
    expect(wallCutsOf(short.elements, short.wall).recesses).toMatchObject([{ a: 0, b: length }]);
  });

  it.each([["an object", {}], ["text", "x"], ["a number", 3], ["an empty entry", [null]], ["an entry without an id", [{ kind: "recess" }]]])("draws the whole wall when its cuts hold %s, and says they can't be read", (_, stored) => {
    const cuts = stored as unknown as readonly WallCut[];
    const m = model({ cuts });
    expect(cutsOf({ cuts })).toEqual({ recesses: [], unfit: [{ id: null, reason: "unreadable" }] });
    expect(plan(m)).toEqual(plan(model()));
    const view = [{ x: -1000, y: -1500 }, { x: 5000, y: -1500 }] as const;
    expect(printed(m, "elevation", ...view)).toEqual(printed(model(), "elevation", ...view));
    expect(m.wall.cuts).toBe(stored);
  });

  it("cuts nothing from a wall of bars and glass, by its function or its material, its own or its type's", () => {
    const glass = definePack({ id: "zz", name: "ZZ glass", version: "1.0.0", kernel: "^1.11.0" }, [
      contribute(MATERIAL_POINT, [{ id: "zz.glass", name: "Glass", category: "glazing", color: "#cde8f5", roughness: 0.1, metalness: 0, pattern: "glass" }]),
    ]);
    const type = { id: "t", version: 1, authoredRev: {}, kind: "element_type", name: "T", forKinds: ["wall"], values: { "architecture.wall_function": "CURTAIN" } } as unknown as BimElement;
    withPackSet(PackSet.create([glass]), () => {
      for (const more of [{ values: { "architecture.wall_function": "CURTAIN" } }, { values: { "material.id": "zz.glass" } }, { typeId: type.id }] as Partial<Wall>[]) {
        const [cut, whole] = [{ cuts: [NICHE], more }, { more }].map((f) => { const m = model(f); return { ...m, elements: { ...m.elements, [type.id]: type } }; });
        if (!cut || !whole) throw new Error("no wall");
        expect(wallCutsOf(cut.elements, cut.wall)).toEqual({ recesses: [], unfit: [{ id: "niche", reason: "framed" }] });
        expect(measuredValue(cut.elements, "w", "qto.volume")).toBe(measuredValue(whole.elements, "w", "qto.volume"));
        expect(plan(cut)).toEqual(plan(whole));
        expect(elementSolid(cut, cut.wall, 0)).toEqual(elementSolid(whole, whole.wall, 0));
      }
    });
  });

  it("doesn't cut what can't be there, and says why", () => {
    expect(reasons([recess("r", "left", [5000, 6000], [0, 1000], 50)])).toEqual(["outside_wall"]);
    expect(reasons([recess("r", "left", [0, 1000], [0, 1000], 196)])).toEqual(["no_wall_left"]);
    expect(reasons([recess("r", "left", [0, 1000], [0, 1000], 195)])).toEqual([]);
    expect(reasons([recess("r", "left", [0, 1000], [0, 1000], 4)])).toEqual(["too_small"]);
    expect(reasons([recess("r", "left", [1000, 0], [0, 1000], 50)])).toEqual(["too_small"]);
    expect(reasons([recess("r", "left", [0, Number.NaN], [0, 1000], 50)])).toEqual(["unreadable"]);
    expect(reasons([{ id: "r", kind: "groove" }])).toEqual(["unknown_kind"]);
    expect(reasons(Array.from({ length: 65 }, (_, i) => recess(`r${i}`, "left", [i * 50, i * 50 + 40], [0, 1000], 50)))).toEqual(["too_many"]);
  });

  it("distinguishes a missing depth from a known shallow recess", () => {
    const { depthMm: _depth, ...missing } = NICHE;
    const bad = model({ cuts: [missing] });
    expect(wallCutsOf(bad.elements, bad.wall).unfit).toEqual([{ id: "niche", reason: "unreadable" }]);
    expect(cutWallReason(bad.elements, bad.wall)).toBe("unread");
    const small = model({ cuts: [{ ...NICHE, depthMm: 4 }] });
    expect(cutWallReason(small.elements, small.wall)).toBeNull();
  });

  it("back to back, the second is left out when no wall would stand between them", () => {
    const back = (depthMm: number, up: readonly [number, number] = [600, 2100]) => recess("back", "right", [2000, 3000], up, depthMm);
    expect(cutsOf({ cuts: [NICHE, back(76)] })).toMatchObject({ recesses: [{ id: "niche" }], unfit: [{ id: "back", reason: "no_wall_left" }] });
    expect(reasons([NICHE, back(75)])).toEqual([]);
    expect(reasons([NICHE, back(150, [2100, 2600])])).toEqual([]);
  });

  it("is whole for readers that can't take a recess, unless one is cut or a cut can't be read", () => {
    const why = (cuts: readonly WallCut[], more?: Partial<Wall>) => { const { elements, wall } = model({ cuts, more }); return cutWallReason(elements, wall); };
    expect([why([]), why([NICHE]), why([{ id: "g", kind: "groove" }]), why({} as unknown as readonly WallCut[])]).toEqual([null, "recess", "unread", "unread"]);
    expect(why([NICHE], { values: { "architecture.wall_function": "CURTAIN" } })).toBeNull();
    expect(why([recess("r", "left", [5000, 6000], [0, 1000], 50)])).toBeNull();
  });

  it("gives a wall with a kind of cut it doesn't know back unchanged", () => {
    const odd = { ...model({ cuts: [{ id: "g", kind: "groove" }, NICHE] }).wall };
    const read = readCoreElement(odd);
    expect(read).toMatchObject({ ok: true });
    if (read.ok) expect(read.element).toBe(odd);
  });
});

const CASES: readonly (readonly [string, Fixture])[] = [
  ["one recess", { cuts: [NICHE] }],
  ["square corners", { cuts: [NICHE], corners: "square" }],
  ["mitred corners, with a recess reaching into each", { cuts: [recess("r", "left", [0, 900], [0, HEIGHT], 80), recess("q", "right", [3000, LENGTH], [600, 2000], 60)], corners: "skew" }],
  ["a recess that ends inside a mitred corner", { cuts: [recess("r", "left", [1000, 3950], [600, 2100], 150)], corners: "square" }],
  ["a gable, with a recess through its ridge", { cuts: [recess("r", "left", [1000, 2200], [600, 9000], 120)], more: GABLE }],
  ["a sloping foot, with a recess past the end", { cuts: [recess("r", "right", [2500, 5000], [600, 1500], 90)], more: SLOPING_FOOT }],
  ["two overlapping depths on a sloping foot", { cuts: [recess("r", "left", [800, 2300], [400, 1100], 160), recess("q", "left", [1600, 3000], [300, 1100], 70)], more: SLOPING_FOOT }],
  ["both faces, overlapping", { cuts: [recess("r", "left", [1000, 2200], [600, 2100], 80), recess("q", "right", [1800, 2900], [1000, 1700], 70)] }],
  ["two depths side by side", { cuts: [recess("r", "left", [1000, 2200], [600, 2100], 60), recess("q", "left", [2200, 3000], [600, 2100], 120)] }],
  ["a window at the back of a recess", { cuts: [recess("r", "left", [800, 2400], [0, 2400], 100)], window: true }],
];

/** Whether a point is in one of the blocks, or null on a block's own edge. */
function filled(blocks: NonNullable<ReturnType<typeof hostSolidBlocks>>, p: Vec2, z: number): number | null {
  let n = 0;
  for (const b of blocks) {
    const turns = b.outline.map((q, i) => { const r = b.outline[(i + 1) % b.outline.length] as Vec2; return (r.x - q.x) * (p.y - q.y) - (r.y - q.y) * (p.x - q.x); });
    const [z0, z1] = [tiltedZ(b.z0, b.tilt0, p), tiltedZ(b.z1, b.tilt1, p)];
    if (turns.some((t) => Math.abs(t) < 1) || Math.abs(z - z0) < 0.01 || Math.abs(z - z1) < 0.01) return null;
    if ((turns.every((t) => t > 0) || turns.every((t) => t < 0)) && z > z0 && z < z1) n++;
  }
  return n;
}

/** What stands across the wall `s` along it and `z` above its level: nothing in its window, less at a recess. */
function standsAcross({ elements, wall }: ReturnType<typeof model>, s: number, z: number): { readonly from: number; readonly to: number } | null {
  const { baseMm, topMm } = sampleWallProfileMm(wall, s, wall.height);
  if (z < baseMm || z > topMm) return null;
  for (const { profile } of hostVoidsOf(elements, wall.id)) {
    const [xs, ys] = [profile.map((p) => p.x), profile.map((p) => p.y)];
    const up = z - wallBaseAtMm(wall, (Math.min(...xs) + Math.max(...xs)) / 2);
    if (s > Math.min(...xs) && s < Math.max(...xs) && up > Math.min(...ys) && up < Math.max(...ys)) return null;
  }
  const here = wallCutsOf(elements, wall).recesses.filter((r) => s > r.a && s < r.b && z > r.footMm + r.lo && z < r.footMm + r.hi);
  const depth = (side: 1 | -1) => Math.max(0, ...here.filter((r) => r.side === side).map((r) => r.depthMm));
  return { from: depth(-1) - THICKNESS / 2, to: THICKNESS / 2 - depth(1) };
}

describe("the wall's body", () => {
  it.each(CASES)("is solid exactly where the wall stands: %s", (_, fixture) => {
    const m = model(fixture);
    const { elements, wall } = m;
    const blocks = hostSolidBlocks(elements, wall, HEIGHT, wallBodyProfile(wall)) ?? [];
    const faces = lineJoinsOf(elements, "w")?.faces;
    if (!faces) throw new Error("no joins");
    let checked = 0;
    // Steps that land on no face or side.
    for (let s = 3.7; s < LENGTH; s += 61.3) for (let y = -97.3; y < 100; y += 13.9) for (let z = -7.1; z < 3200; z += 97.7) {
      const t = (y + THICKNESS / 2) / THICKNESS;
      if (s < faces.startRight + (faces.startLeft - faces.startRight) * t || s > faces.endRight + (faces.endLeft - faces.endRight) * t) continue;
      const got = filled(blocks, { x: s, y }, z);
      if (got === null) continue;
      const stands = ((part) => part !== null && y > part.from && y < part.to)(standsAcross(m, s, z));
      // One block, never two over each other.
      if (got !== (stands ? 1 : 0)) throw new Error(`${got} blocks at ${s}, ${y}, ${z}; the wall ${stands ? "stands" : "doesn't stand"} there`);
      checked++;
    }
    expect(checked).toBeGreaterThan(10_000);
  });

  it("is never given as one face with holes, which would draw it without the recess", () => {
    const door = model({ window: true }), cut = model({ window: true, cuts: [NICHE] }), glazed = model({ window: true, cuts: [NICHE], more: { values: { "architecture.wall_function": "CURTAIN" } } });
    expect(hostElevation(door.elements, door.wall, HEIGHT)?.areas).toHaveLength(1);
    expect(hostElevation(cut.elements, cut.wall, HEIGHT)).toBeNull();
    expect(hostElevation(glazed.elements, glazed.wall, HEIGHT)).toEqual(hostElevation(door.elements, door.wall, HEIGHT));
  });

  it("is met by a line at the back of the recess, as one stretch however many slices it crosses", () => {
    const m = model({ cuts: [NICHE, recess("shallow", "right", [1500, 3000], [600, 2100], 30)] });
    const met = (x: number) => throughModel(m, { from: { x, y: 500, z: 1000 }, direction: { x: 0, y: -1, z: 0 } }).map((c) => [c.elementId, Math.round(c.fromMm), Math.round(c.toMm ?? -1)]);
    expect([500, 1200, 1800, 2600].map(met)).toEqual([[["w", 400, 600]], [["w", 520, 600]], [["w", 520, 570]], [["w", 400, 570]]]);
  });

  it("answers across the wall as a list, with less behind a recess", () => {
    const { elements, wall } = model({ cuts: [recess("r", "left", [800, 2400], [0, 2400], 100)] });
    expect(solidAcross(wall, wallCutsOf(elements, wall).recesses)).toEqual([{ from: -100, to: 0 }]);
    expect(solidAcross(wall, [])).toEqual([{ from: -100, to: 100 }]);
  });

  it("keeps 5 mm between opposing cuts when an unrelated recess has a nearby back plane", () => {
    const left = recess("A-left", "left", [500, 1500], [500, 1500], 100);
    const right = recess("A-right", "right", [500, 1500], [500, 1500], 95);
    const other = recess("B", "left", [2000, 3000], [500, 1500], 100.2);
    for (const cuts of [[left, right], [left, right, other], [other, right, left]]) {
      const m = model({ cuts });
      const blocks = hostSolidBlocks(m.elements, m.wall, HEIGHT) ?? [];
      expect(filled(blocks, { x: 1050, y: -0.1 }, 970)).toBe(1);
      expect(filled(blocks, { x: 1050, y: 0.1 }, 970)).toBe(0);
      expect(plan(m, 970).lines).toEqual(expect.arrayContaining([[500, -5, 1500, -5], [500, 0, 1500, 0]]));
      expect(measuredValue(m.elements, "w", "qto.volume")).toBeCloseTo(4 * 2.7 * 0.2 - 0.195 - (cuts.includes(other) ? 0.1002 : 0), 9);
    }
  });

  it("holds less wall, by the size of the recess, and keeps its face area", () => {
    const measured = (f: Fixture, key = "qto.volume") => measuredValue(model(f).elements, "w", key);
    const plain = measured({});
    expect(plain).toBeCloseTo(4 * 2.7 * 0.2, 9);
    expect(measured({ cuts: [NICHE] })).toBeCloseTo(4 * 2.7 * 0.2 - 1.2 * 1.5 * 0.12, 9);
    expect(measured({ cuts: [NICHE] }, "qto.area_net")).toBe(measured({}, "qto.area_net"));
    // Two in one face that overlap take what they share once, down to the deeper back.
    const both = [recess("r", "left", [1000, 2200], [600, 2100], 60), recess("q", "left", [1800, 3000], [1100, 2600], 120)];
    for (const cuts of [both, [...both].reverse()]) expect(measured({ cuts })).toBeCloseTo(4 * 2.7 * 0.2 - 1.2 * 1.5 * (0.06 + 0.12) + 0.4 * 1 * 0.06, 9);
    // Where the window already took the wall, the recess takes nothing more.
    expect(measured({ cuts: [recess("r", "left", [1000, 2200], [600, 2400], 100)], window: true })).toBeCloseTo((4 * 2.7 - 1.2 * 1.5) * 0.2 - 1.2 * 0.3 * 0.1, 9);
  });
});

describe("in plan", () => {
  it("draws two in one face that overlap as one hollow with a step, each part to the deeper back", () => {
    const { fills, lines } = plan(model({ cuts: [recess("r", "left", [1000, 2200], [600, 2100], 60), recess("q", "left", [1800, 3000], [600, 2100], 120)] }));
    expect(fills).toHaveLength(1);
    expect(lines).toEqual(expect.arrayContaining([[1000, 40, 1000, 100], [1000, 40, 1800, 40], [1800, -20, 1800, 40], [3000, -20, 3000, 100]]));
    expect(lines.filter((l) => l[0] === 2200 || l[2] === 2200).every((l) => l[1] === l[3])).toBe(true);
  });

  it("draws the back and sides of a recess, and one fill with no seam", () => {
    const { fills, lines } = plan(model({ cuts: [NICHE] }));
    expect(fills).toHaveLength(1);
    expect(lines).toEqual(expect.arrayContaining([[0, 100, 1000, 100], [2200, 100, 4000, 100], [1000, -20, 2200, -20], [1000, -20, 1000, 100], [2200, -20, 2200, 100], [0, -100, 4000, -100]]));
    expect(lines).toHaveLength(8);
  });

  it("draws no end or side across a recess that runs to the end of the wall, whichever way it runs", () => {
    const lines = (angle: number) => plan(model({ angle, cuts: [recess("r", "left", [1000, LENGTH], [0, HEIGHT], 100)] })).lines.map((l) => Math.round(Math.hypot(l[2] - l[0], l[3] - l[1]))).sort((a, b) => a - b);
    for (const angle of ANGLES) expect(lines(angle)).toEqual(lines(0));
  });

  it("draws nothing of a recess above or below the cut", () => {
    const plain = plan(model());
    expect(plan(model({ cuts: [NICHE] }), 500)).toEqual(plan(model(), 500));
    expect(plan(model({ cuts: [{ ...NICHE, bottomMm: 2100, topMm: 2500 }] }))).toEqual(plain);
  });

  it("stops a window's jamb at the back of the recess it stands in", () => {
    const { fills, lines } = plan(model({ cuts: [recess("r", "left", [800, 2400], [0, 2400], 100)], window: true }));
    expect(fills).toHaveLength(2);
    expect(lines).toEqual(expect.arrayContaining([[1000, -100, 1000, 0], [2200, -100, 2200, 0], [800, 0, 1000, 0], [2200, 0, 2400, 0], [800, 0, 800, 100]]));
  });
});

const within = (lines: readonly Seg[], u: readonly [number, number], v: readonly [number, number]) => lines.filter((l) => l[0] >= u[0] && l[2] <= u[1] && Math.min(l[1], l[3]) >= v[0] && Math.max(l[1], l[3]) <= v[1]);

describe("in the views", () => {
  it("shows on its own face and leaves the other face plain", () => {
    const m = model({ cuts: [NICHE] });
    // Looking at the wall's right face, x along the cut is 1000 more than along the wall.
    const back = printed(m, "elevation", { x: -1000, y: -1500 }, { x: 5000, y: -1500 });
    expect(within(back, [1010, 4990], [10, 2690])).toEqual([]);
    const front = within(printed(m, "elevation", { x: 5000, y: 1500 }, { x: -1000, y: 1500 }), [1010, 4990], [10, 2690]);
    expect([...new Set(front.map(String))].sort()).toEqual([[2800, 600, 2800, 2100], [2800, 600, 4000, 600], [2800, 2100, 4000, 2100], [4000, 600, 4000, 2100]].map(String).sort());
  });

  it.each(CASES)("draws no line where two pieces of the body only meet: %s", (_, fixture) => {
    const m = model(fixture);
    const solid = elementSolid(m, m.wall, 0);
    if (!solid?.outline) throw new Error("no outline");
    // A joint leaves the wall the same a little to each side of it, all the way round.
    for (const { a, b } of solid.outline) {
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
      const d = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
      const size = Math.hypot(d.x, d.y, d.z);
      const up = Math.abs(d.z) > size * 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 };
      const unit = (v: typeof d) => { const l = Math.hypot(v.x, v.y, v.z); return { x: v.x / l, y: v.y / l, z: v.z / l }; };
      const cross = (p: typeof d, q: typeof d) => unit({ x: p.y * q.z - p.z * q.y, y: p.z * q.x - p.x * q.z, z: p.x * q.y - p.y * q.x });
      const e1 = cross(d, up), e2 = cross(d, e1);
      const blocks = hostSolidBlocks(m.elements, m.wall, HEIGHT, wallBodyProfile(m.wall)) ?? [];
      const ring = Array.from({ length: 24 }, (_unused, i) => (i + 0.37) * (Math.PI / 12)).map((t) => {
        const [c, s] = [Math.cos(t) * 1.5, Math.sin(t) * 1.5];
        return filled(blocks, { x: mid.x + e1.x * c + e2.x * s, y: mid.y + e1.y * c + e2.y * s }, mid.z + e1.z * c + e2.z * s);
      }).filter((v) => v !== null);
      const solidShare = ring.filter((v) => v > 0).length / ring.length;
      // Flat (half) or buried (all) would be a joint.
      expect({ a, b, flat: Math.abs(solidShare - 0.5) < 0.02 || solidShare === 1 }).toEqual({ a, b, flat: false });
    }
  });

  it("keeps one outline whichever way the wall runs, and whatever two depths nearly agree", () => {
    const box = (id: string, face: "left" | "right", from: number, depthMm: number) => recess(id, face, [from, from + 800], [600, 1500], depthMm);
    const count = (angle: number, cuts: readonly WallCut[]) => { const m = model({ angle, cuts }); return elementSolid(m, m.wall, 0)?.outline?.length; };
    for (const angle of [0, ...ANGLES]) expect(count(angle, [box("r", "left", 500, 50), box("q", "right", 500, 50), box("s", "left", 2000, 100)])).toBe(12 * 4);
    // Backs that each lie close to the next, on both faces.
    expect(count(0.5, [box("p", "left", 100, 100), box("q", "right", 1100, 100.009), box("r", "left", 2100, 99.982)])).toBe(12 * 4);
    // 3.937 in is 99.9998 mm: a slice as thin as the distance at which two points count as one.
    for (const depth of [99.9998, 100, 100 + 1e-9, 100.0001, 100.0002, 100.001, 100.01, 100.05, 100.1, 100.2, 100.3, 101]) {
      const cuts = [box("r", "left", 500, 100), box("s", "left", 2000, depth)];
      expect({ depth, lines: count(0.5, cuts) }).toEqual({ depth, lines: 12 * 3 });
      expect(cutsOf({ cuts }).recesses.map((r) => r.depthMm)).toEqual([100, depth]);
    }
  });

  it("has no line inside the solid wall where a section crosses a recess, under the fill either", () => {
    const lines = printed(model({ cuts: [NICHE] }), "section", { x: 1600, y: -1000 }, { x: 1600, y: 1000 });
    // y 1000 along the cut is the middle of the wall; the back of the recess is at 980.
    const back = lines.filter((l) => l[0] === 980 && l[2] === 980).map(String);
    expect([...new Set(back)]).toEqual(["980,600,980,2100"]);
  });

  it("has the same outline, and no other line, under a graphic style with a fill", () => {
    const across = (cuts: readonly WallRecess[], styled: boolean) =>
      [...new Set(printed(model({ cuts, more: { classId: "struct.wall" } }), "section", { x: 1600, y: -1000 }, { x: 1600, y: 1000 }, 1, styled).filter((l) => l[0] === l[2] && l[0] >= 900 && l[0] <= 1100).map(String))].sort();
    expect(across([NICHE], true)).toEqual(across([NICHE], false));
    expect(across([NICHE], true)).toContain("980,600,980,2100");
    // Styled, a wall with none keeps its two faces and nothing between.
    expect(across([], true)).toEqual(["1100,0,1100,2700", "900,0,900,2700"]);
  });

  it("keeps the back of a recess where another is nearly as deep, on either face", () => {
    const box = (id: string, face: "left" | "right", from: number, depthMm: number) => recess(id, face, [from, from + 1000], [600, 1500], depthMm);
    for (const [first, second] of [[box("r", "left", 500, 100), box("s", "left", 2500, 100.5)], [box("r", "left", 500, 99), box("s", "right", 2500, 100)]] as const) {
      const lines = printed(model({ cuts: [first, second] }), "section", { x: 1000, y: -1000 }, { x: 1000, y: 1000 }, 1);
      // The faces are at 900 and 1100 along the cut.
      expect([...new Set(within(lines, [905, 1095], [10, 2690]).filter((l) => l[0] === l[2]).map(String))]).toEqual([`${1100 - first.depthMm},600,${1100 - first.depthMm},1500`]);
    }
  });

  /** The wall with a round window 600 across, `s` along it. */
  function roundWindow(s: number, sillMm: number, cut: WallRecess): ReturnType<typeof model> {
    const m = twoLevels("round");
    line(m, "w", { x: 0, y: 0 }, { x: LENGTH, y: 0 });
    m.ok({ type: "create_hosted", elementId: "o", kind: "opening", openingType: "opening", mark: "O", hostId: "w", s, side: 1, size: { widthMm: 600, heightMm: 600 }, values: { "opening.sill_mm": sillMm, "opening.shape": "round" } });
    const wall = { ...m.head.elements.w, cuts: [cut] } as unknown as Wall;
    return { ...m.head, elements: { ...m.head.elements, w: wall }, wall };
  }

  it("cuts a round window's curve cleanly, where a recess leaves only a sliver of wall beside it", () => {
    const m = roundWindow(2179, 1183, recess("r", "right", [2221, 2820], [1613, 2700], 113));
    const solid = elementSolid(m, m.wall, 0);
    if (!solid) throw new Error("no body");
    const edges = projectSolid(solid, sectionProjector({ x: 0, y: -40 }, { x: LENGTH, y: -40 }, 1, 1)).cutEdges ?? [];
    expect(edges.length).toBeGreaterThan(30);
    // Without the sliver, a line a millimetre or two long would run up the side of where it was.
    expect(edges.filter(({ a, b }) => Math.abs(a.u - b.u) < 0.01 && Math.abs(a.v - b.v) > 0.5 && Math.abs(a.v - b.v) < 5)).toEqual([]);
  });

  it("keeps the sides of a recess beside a round window in a section along the wall, and adds none", () => {
    /** The upright lines longer than 100 inside the wall, as x, from, to. The window is 1700 to 2300 along and 900 to 1500 up. */
    const upright = (from: number, to: number) => {
      const lines = printed(roundWindow(2000, 900, recess("r", "left", [from, to], [600, 1500], 100)), "section", { x: 0, y: 50 }, { x: LENGTH, y: 50 }, 1);
      return within(lines, [10, LENGTH - 10], [0, HEIGHT]).filter((l) => l[0] === l[2] && Math.abs(l[3] - l[1]) > 100).map((l) => [l[0], Math.min(l[1], l[3]), Math.max(l[1], l[3])]);
    };
    expect(upright(500, 1500)).toEqual(expect.arrayContaining([[500, 600, 1500], [1500, 600, 1500]]));
    for (const to of [1500, 1699, 1701, 1702, 1708, 1750, 1850, 2000, 2292, 2299, 2600]) {
      const found = upright(500, to);
      expect({ to, astray: found.filter(([x, lo, hi]) => (x !== 500 && x !== to) || (lo ?? 0) < 600 || (hi ?? 0) > 1500) }).toEqual({ to, astray: [] });
      // The window takes out the middle of a side that stands in it.
      const across = Math.sqrt(Math.max(0, 300 ** 2 - (to - 2000) ** 2));
      const length = found.filter(([x]) => x === to).reduce((n, [, lo, hi]) => n + (hi ?? 0) - (lo ?? 0), 0);
      if (300 - across > 100) expect({ to, off: Math.abs(length - (900 - 2 * across)) < 12 }).toEqual({ to, off: true });
    }
    // Both sides of one a millimetre wide.
    expect(upright(1000, 1001)).toEqual(expect.arrayContaining([[1000, 600, 1500], [1001, 600, 1500]]));
  });

  it.each(CASES)("leaves no gap in the outline: %s", (_, fixture) => {
    const m = model(fixture);
    const outline = elementSolid(m, m.wall, 0)?.outline ?? [];
    expect(outline.length).toBeGreaterThan(12);
    // At every corner three lines meet; one that runs on through it counts twice.
    for (const p of outline.flatMap(({ a, b }) => [a, b])) {
      const meeting = outline.reduce((n, { a, b }) => {
        const [d, v] = [{ x: b.x - a.x, y: b.y - a.y, z: b.z - a.z }, { x: p.x - a.x, y: p.y - a.y, z: p.z - a.z }];
        const size = Math.hypot(d.x, d.y, d.z);
        const t = (v.x * d.x + v.y * d.y + v.z * d.z) / size;
        const off = Math.hypot(v.x - (d.x * t) / size, v.y - (d.y * t) / size, v.z - (d.z * t) / size);
        return off > 0.3 || t < -0.3 || t > size + 0.3 ? n : n + (t < 0.3 || t > size - 0.3 ? 1 : 2);
      }, 0);
      expect({ p, open: meeting < 3 }).toEqual({ p, open: false });
    }
  });

  it("gives one recess the twelve lines of the wall and twelve of its own, and other walls no outline", () => {
    const m = model({ cuts: [NICHE] });
    expect(elementSolid(m, m.wall, 0)?.outline).toHaveLength(24);
    const window = model({ window: true });
    const solid = elementSolid(window, window.wall, 0);
    expect(solid).not.toHaveProperty("outline");
    expect(outlineEdges(solid?.pieces ?? [])).toHaveLength(24);
  });
});

describe("a pipe in a recess", () => {
  const RULE: RoutingZoneRule = { id: "concealed", label: "Concealed", severity: "warning", appliesTo: { domains: ["pipe"] }, allowedZones: ["wall_cavity"], citation: { source: "Test" } };
  /** Copper along the wall, 1 m up, `y` off its centre. */
  function violations(cuts: readonly WallCut[], y: number, rule: RoutingZoneRule, more: Partial<Wall> = {}, [from, to] = [{ x: 1100, z: 1000 }, { x: 2100, z: 1000 }]) {
    const m = model({ cuts, more });
    const pipe = { id: "p", version: 1, authoredRev: {}, kind: "run_segment", domain: "pipe", systemId: "s", levelId: "L1", start: { ...from, y }, end: { ...to, y }, size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, links: {}, branches: [], flow: 0 };
    const system = { id: "s", version: 1, authoredRev: {}, kind: "mep_system", name: "Water", systemKind: "domestic_cold_water", domain: "pipe" };
    return evaluateRoutingZones({ ...m, elements: { ...m.elements, p: pipe, s: system } as unknown as ModelState["elements"] }, { rules: [rule] }).violations;
  }
  const exposed = (cuts: readonly WallCut[], y: number, clearance?: number): number =>
    violations(cuts, y, clearance === undefined ? RULE : { ...RULE, wallFaceClearanceMm: clearance }).length;

  it("is in the room, not concealed in the wall", () => {
    expect(exposed([], 40)).toBe(0);
    expect(exposed([NICHE], 40)).toBe(1);
    expect(exposed([NICHE], -60)).toBe(0);
    expect(exposed([recess("other", "left", [2500, 3500], [600, 2100], 120)], 40)).toBe(0);
  });

  it("is one finding for one run in one wall, however many recesses part them", () => {
    const three = [1300, 1600, 1900].map((from, i) => recess(`r${i}`, "left", [from, from + 100], [600, 2100], 120));
    for (const cuts of [[], three]) {
      const found = violations(cuts, 40, { ...RULE, disallowedWallTags: ["cmu"] }, { wallType: "cmu" });
      expect(found.map((v) => v.code)).toEqual(["routing_zone_disallowed_wall"]);
    }
  });

  it("may run on past the wall where the recess is open to its edge", () => {
    const cmu = { ...RULE, disallowedWallTags: ["cmu"] };
    const found = (cut: WallRecess, from: { x: number; z: number }, to: { x: number; z: number }) => violations([cut], 40, cmu, { wallType: "cmu" }, [from, to]).filter((v) => v.code === "routing_zone_disallowed_wall").length;
    const riser = [{ x: 1500, z: 100 }, { x: 1500, z: 2900 }] as const;
    expect(found(recess("r", "left", [1000, 2000], [0, HEIGHT], 120), ...riser)).toBe(0);
    expect(found(recess("r", "left", [1000, 2000], [0, 2000], 120), ...riser)).toBe(1);
    for (const past of [1, 24, 500]) expect(found(recess("r", "left", [0, LENGTH], [0, HEIGHT], 120), { x: 300, z: 1000 }, { x: LENGTH + past, z: 1000 })).toBe(0);
    expect(found(recess("r", "left", [0, 2500], [0, HEIGHT], 120), { x: 300, z: 1000 }, { x: LENGTH + 1, z: 1000 })).toBe(1);
  });

  it("needs its clearance to the back of the recess when the rule asks for one", () => {
    expect(exposed([], -30, 10)).toBe(0);
    expect(exposed([NICHE], -30, 10)).toBe(1);
    expect(exposed([NICHE], -58, 10)).toBe(0);
  });
});

describe("copies and comparisons", () => {
  it("gives a guest the same body, and none of what else is stored among the cuts", () => {
    const odd = { id: "Smith's safe", kind: "hidden", note: "behind the painting" };
    const m = model({ cuts: [{ ...NICHE, id: "Smith's safe" }, odd, recess("over", "right", [-300, 700], [900, 9000], 40)], more: SLOPING_FOOT });
    const copy = playCopy(m).model, guest = copy.elements.w;
    if (guest?.kind !== "wall") throw new Error("no wall");
    const body = (elements: ModelState["elements"], wall: Wall) => hostSolidBlocks(elements, wall, HEIGHT, wallBodyProfile(wall));
    expect(body(m.elements, m.wall)?.length).toBeGreaterThan(3);
    expect(body(copy.elements, guest)).toEqual(body(m.elements, m.wall));
    expect(JSON.stringify(guest)).not.toMatch(/Smith|hidden|painting/);
    expect(guest.cuts).toHaveLength(2);
    expect(playCopy(model()).model.elements.w).not.toHaveProperty("cuts");
  });

  it("calls a recess a change of shape when a branch is compared with its base", () => {
    const [was, now] = [model(), model({ cuts: [NICHE] })];
    expect(compareElementsToBase({ w: was.wall }, { w: now.wall }, ["w"]).changed).toEqual([{ id: "w", kind: "wall", categories: ["geometry"] }]);
  });
});
