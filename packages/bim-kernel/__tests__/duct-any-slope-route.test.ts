/**
 * @jest-environment node
 *
 * `route_run` with `riseStyle: "vertices"` draws a duct at the slope its points give it. A leg nearly level or nearly
 * upright is a mistake in the points and says so, a connected app that can't take the slope is named, and every
 * other rise style, pipe and conduit keep the slopes they had.
 */
import { FIRST_PARTY_ADDONS } from "../../bim-first-party/src";
import { DEFAULT_SETTINGS, ROUTING_ANY_SLOPE_FEATURE, fittingBody, planCommit, routeJoinFace, segmentRings, segmentWidthAxis, validateModel, withUpgradePolicy, type Command, type ModelState, type RunFitting, type RunSegment, type RunSize } from "../src";
import { PackSet, withPackSet } from "../src/packs";

const PACKS = PackSet.create(FIRST_PARTY_ADDONS);
const RAD = Math.PI / 180;
const ROUND: RunSize = { shape: "round", diameter: 203.2 };
const EVERY = () => true;
const OLDER = (feature: string | null) => feature !== ROUTING_ANY_SLOPE_FEATURE;
type Route = Extract<Command, { type: "route_run" }>;

let n = 0;
/** The model after the command, or the words it was refused with. */
function plan(model: ModelState, command: Command, reads: (feature: string | null) => boolean = EVERY): ModelState | string {
  const d = withPackSet(PACKS, () => withUpgradePolicy(reads, () => planCommit(model, [], { idempotencyKey: `slope-${++n}`, baseRevision: model.revision, actor: { id: "eng", name: "Eng", kind: "human" }, command }, () => "2026-12-29T00:00:00.000Z")));
  return d.ok ? d.model : d.error.message;
}
function start(): ModelState {
  const m = plan({ modelId: "slopes", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS }, { type: "create_level", levelId: "L", name: "Level 1", elevationMm: 0 });
  if (typeof m === "string") throw new Error(m);
  return m;
}
/** One 3 m leg `slope` degrees off level. */
const leg = (slope: number, extra: Partial<Route> = {}): Route => ({
  type: "route_run", idPrefix: "d", levelId: "L", domain: "duct", size: ROUND, elevationMm: 1000, riseStyle: "vertices",
  system: { id: "sa", kind: "supply_air", name: "Supply" },
  points: [{ x: 0, y: 0, elevationMm: 1000 }, { x: 3000 * Math.cos(slope * RAD), y: 0, elevationMm: 1000 + 3000 * Math.sin(slope * RAD) }],
  ...extra,
});

describe("a duct leg nearly level or nearly upright", () => {
  it.each([[0.05, "0.05°"], [0.3, "0.3°"], [0.49, "0.49°"]])("is refused at %s° off level, with what to check", (lean, words) => {
    expect(plan(start(), leg(lean))).toBe(`Leg 1 is ${words} off level; draw it level or at least half a degree off. Check the heights of its points`);
    expect(plan(start(), leg(90 - lean))).toBe(`Leg 1 is ${words} off upright; draw it straight up and down or at least half a degree off. Check where its points are in plan`);
  });
  it("never rounds a refused leg up to the half degree it is short of", () => {
    expect(plan(start(), leg(0.4979))).toMatch(/^Leg 1 is 0\.49° off level/);
  });
});

/** A leg 2.5 m long at height `z`, `lean` degrees off level or upright. At 0.5°, points kept to 0.001 mm put it a hair under. */
const high = (z: number, lean: number, upright: boolean): Route => {
  const mm = (v: number) => Math.round(v * 1000) / 1000;
  const [run, rise] = [2500 * Math.cos(lean * RAD), 2500 * Math.sin(lean * RAD)];
  return leg(0, { elevationMm: z, points: [{ x: 5000, y: 0, elevationMm: z }, { x: mm(5000 + (upright ? rise : run)), y: 0, elevationMm: mm(z + (upright ? run : rise)) }] });
};
describe.each([1000, 3000, 10000])("the half degree at elevation %d", (z) => {
  it.each([["level", false], ["upright", true]] as const)("is taken exactly at the limit off %s, and refused just under it", (from, upright) => {
    expect(typeof plan(start(), high(z, 0.5, upright))).toBe("object");
    expect(plan(start(), high(z, 0.498, upright))).toMatch(new RegExp(`^Leg 1 is 0\\.49° off ${from}`));
  });
});

describe("a slope no list holds", () => {
  it("is refused in plain words while a connected app can't take it", () => {
    expect(plan(start(), leg(20), OLDER)).toBe("Leg 1 slopes at 20°, and the model server or a connected app can't take a run at that slope yet. Update it, or draw the leg level, upright or at 15°, 22½°, 30°, 45°, 60°, 67½° or 75°");
  });
  it.each([0, 15, 22.5, 30, 45, 60, 67.5, 75, 90])("is not what %s° is: every app takes that one", (slope) => {
    expect(typeof plan(start(), leg(slope), OLDER)).toBe("object");
  });
  it.each(["vertical", "45", "60", "22.5"] as const)("is never drawn by riseStyle %s, whatever the heights say", (riseStyle) => {
    const m = plan(start(), leg(20, { riseStyle }));
    if (typeof m === "string") return;
    const slopes = Object.values(m.elements).flatMap((el) => el.kind === "run_segment" ? [Math.atan2(Math.abs(el.end.z - el.start.z), Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y)) / RAD] : []);
    const made = riseStyle === "vertical" ? 90 : Number(riseStyle);
    for (const s of slopes) expect(Math.min(Math.abs(s), Math.abs(s - made))).toBeLessThan(0.01);
  });
  it("stays refused for conduit and pipe", () => {
    const conduit = leg(20, { domain: "conduit", size: { shape: "conduit", tradeSizeMm: 19.05, conduitType: "emt" }, system: { id: "p", kind: "power", name: "Power" } });
    const pipe = leg(20, { domain: "pipe", size: { shape: "pipe", nominalMm: 50.8, material: "copper" }, system: { id: "cw", kind: "domestic_cold_water", name: "Water" } });
    expect(plan(start(), conduit)).toMatch(/^Leg 1 climbs at an angle; legs run level/);
    expect(typeof plan(start(), pipe)).toBe("string");
  });
});

it("a branch off a sloping duct says that the duct slopes", () => {
  const m = plan(start(), leg(45));
  if (typeof m === "string") throw new Error(m);
  const mid = 1500 * Math.cos(45 * RAD);
  const words = plan(m, { ...leg(0), idPrefix: "b", riseStyle: "vertical", elevationMm: 1000 + mid, from: { kind: "run_branch", segmentId: "d-s1" }, points: [{ x: mid, y: 0 }, { x: mid, y: 2000 }] });
  expect(words).toMatch(/^Branches leave level or upright runs only; .+ slopes$/);
});

describe("a rectangular or oval duct that leans close to upright", () => {
  const RECT: RunSize = { shape: "rect", width: 500, height: 300 };
  const OVAL: RunSize = { shape: "oval", width: 500, height: 300 };

  it.each([RECT, OVAL])("keeps an unconnected leaning duct and both join faces square to travel (%j)", (size) => {
    // A lone duct 2.4 degrees off plumb leans north. Its width lies east-west.
    const m = plan(start(), leg(0, { size, points: [{ x: 0, y: 0, elevationMm: 1000 }, { x: 0, y: 125.627, elevationMm: 3997.368 }] }));
    if (typeof m === "string") throw new Error(m);
    const piece = m.elements["d-s1"];
    if (piece?.kind !== "run_segment") throw new Error("missing duct");
    const width = segmentWidthAxis(m.elements, piece);
    const dy = piece.end.y - piece.start.y;
    const dz = piece.end.z - piece.start.z;
    expect(Math.atan2(dy, dz) / RAD).toBeCloseTo(2.4, 3);
    expect(Math.abs(width.x)).toBeCloseTo(1, 9);
    const rings = withPackSet(PACKS, () => segmentRings(m.elements, piece));
    for (const port of ["start", "end"] as const) {
      const face = routeJoinFace(m.elements, { kind: "run_end", elementId: piece.id, port });
      expect(face?.ring.a).toEqual(rings[port].a);
      const { a, b } = rings[port];
      expect(Math.hypot(a.x, a.y, a.z)).toBeCloseTo(250, 6);
      expect(Math.hypot(b.x, b.y, b.z)).toBeCloseTo(150, 6);
      for (const v of [a, b]) expect((v.y * dy + v.z * dz) / Math.hypot(dy, dz)).toBeCloseTo(0, 8);
    }
  });

  it("retains the default width of a genuinely upright duct", () => {
    const m = plan(start(), leg(90, { size: RECT }));
    if (typeof m === "string") throw new Error(m);
    const piece = m.elements["d-s1"];
    if (piece?.kind !== "run_segment") throw new Error("missing riser");
    expect(segmentWidthAxis(m.elements, piece)).toEqual({ x: 0, y: 1, z: 0 });
  });
  /** Two legs, each by its slope and heading, degrees. */
  const bend = (size: RunSize, a: readonly [slope: number, heading: number], b: readonly [slope: number, heading: number]): Route => {
    let at = [0, 0, 3000];
    const points = [at, ...[a, b].map(([slope, heading]) => (at = [at[0]! + 4000 * Math.cos(heading * RAD) * Math.cos(slope * RAD), at[1]! + 4000 * Math.sin(heading * RAD) * Math.cos(slope * RAD), at[2]! + 4000 * Math.sin(slope * RAD)]))];
    return leg(0, { size, elevationMm: 3000, points: points.map(([x, y, z]) => ({ x: x!, y: y!, elevationMm: z! })) });
  };
  /** How far each leg's width is drawn out of square to it, as a sine. */
  const skews = (m: ModelState): number[] => Object.values(m.elements).filter((el): el is RunSegment => el.kind === "run_segment").map((seg) => {
    const w = segmentWidthAxis(m.elements, seg);
    const d = [seg.end.x - seg.start.x, seg.end.y - seg.start.y, seg.end.z - seg.start.z] as const;
    return Math.abs(w.x * d[0] + w.y * d[1] + w.z * d[2]) / Math.hypot(...d);
  });
  it.each([RECT, OVAL])("isn't drawn where its lean twists the elbow: 87.6° off to the side (%j)", (size) => {
    for (const [a, b] of [[[0, 0], [87.6, 90]], [[87.6, 0], [0, 90]], [[87.6, 0], [-20, 90]], [[90, 0], [87.6, 90]]] as const) {
      expect(plan(start(), bend(size, a, b))).toMatch(/^A leg at point 2 leans a little off upright, across the way its width lies, which twists a rectangular size at the turn\./);
      expect(typeof plan(start(), bend(ROUND, a, b))).toBe("object");
    }
  });
  it("is drawn where it leans the way the duct runs, or so little that it lines up", () => {
    for (const size of [RECT, OVAL]) for (const [a, b] of [[[0, 0], [87.6, 0]], [[87.6, 0], [0, 0]], [[0, 0], [89, 90]], [[0, 0], [90, 0]]] as const) {
      const m = plan(start(), bend(size, a, b));
      if (typeof m === "string") throw new Error(m);
      expect(Math.max(...skews(m))).toBeLessThanOrEqual(0.03);
    }
  });

  const absAxis = (v: { x: number; y: number; z: number }) => [Math.abs(v.x), Math.abs(v.y), Math.abs(v.z)];

  it.each([
    [RECT, 0.5, 1],
    [RECT, 1, 1],
    [RECT, 1.6, 1],
    [RECT, 1, -1],
    [OVAL, 1, 1],
    [OVAL, 1.6, -1],
  ] as const)("lines up an upright segment and a joined %s° leaning north/south segment at the bend (%j)", (size, leanDeg, dirY) => {
    const dy = dirY * 3000 * Math.sin(leanDeg * RAD);
    const dz = 3000 * Math.cos(leanDeg * RAD);
    const m = plan(start(), leg(0, {
      size,
      elevationMm: 0,
      points: [
        { x: 0, y: 0, elevationMm: 0 },
        { x: 0, y: 0, elevationMm: 3000 },
        { x: 0, y: dy, elevationMm: 3000 + dz },
      ],
    }));
    if (typeof m === "string") throw new Error(m);
    expect(validateModel(m)).toEqual([]);
    const uprightSeg = m.elements["d-s1"];
    const leaningSeg = m.elements["d-s2"];
    const elbow = Object.values(m.elements).find((el): el is RunFitting => el.kind === "run_fitting" && el.fittingType === "elbow");
    if (uprightSeg?.kind !== "run_segment" || leaningSeg?.kind !== "run_segment" || !elbow) throw new Error("missing run elements");
    // Upright stays at the default north-south width (0, 1, 0), and the leaning segment aligns with it instead of turning a quarter turn to (-1, 0, 0).
    expect(segmentWidthAxis(m.elements, uprightSeg)).toEqual({ x: 0, y: 1, z: 0 });
    expect(segmentWidthAxis(m.elements, leaningSeg)).toEqual({ x: 0, y: 1, z: 0 });
    const [upRings, leanRings, body] = withPackSet(PACKS, () => [
      segmentRings(m.elements, uprightSeg),
      segmentRings(m.elements, leaningSeg),
      fittingBody(m.elements, elbow),
    ]);
    expect(upRings.end.a).toEqual({ x: 0, y: 250, z: 0 });
    expect(leanRings.start.a).toEqual({ x: 0, y: 250, z: 0 });
    const elbowRings = body.tubes[0]?.rings ?? [];
    expect(elbowRings.length).toBeGreaterThanOrEqual(2);
    expect(Math.abs(elbowRings[0]!.a.y)).toBeCloseTo(250, 3);
    expect(Math.abs(elbowRings.at(-1)!.a.y)).toBeCloseTo(250 * Math.cos(leanDeg * RAD), 2);
  });

  it("lines up a leaning segment below an upright one", () => {
    const dy = 3000 * Math.sin(1 * RAD);
    const dz = 3000 * Math.cos(1 * RAD);
    const m = plan(start(), leg(0, {
      size: RECT,
      elevationMm: 0,
      points: [
        { x: 0, y: 0, elevationMm: 0 },
        { x: 0, y: dy, elevationMm: dz },
        { x: 0, y: dy, elevationMm: dz + 3000 },
      ],
    }));
    if (typeof m === "string") throw new Error(m);
    expect(validateModel(m)).toEqual([]);
    const leaningSeg = m.elements["d-s1"];
    const uprightSeg = m.elements["d-s2"];
    if (leaningSeg?.kind !== "run_segment" || uprightSeg?.kind !== "run_segment") throw new Error("missing segments");
    expect(segmentWidthAxis(m.elements, leaningSeg)).toEqual({ x: 0, y: 1, z: 0 });
    expect(segmentWidthAxis(m.elements, uprightSeg)).toEqual({ x: 0, y: 1, z: 0 });
  });

  it.each([
    ["level north -> up -> 0.51° north", [0, 3000, 0], [0, 3000, 3000], [0, 3000 + 3000 * Math.sin(0.51 * RAD), 3000 + 3000 * Math.cos(0.51 * RAD)], [1, 0, 0]],
    ["level east -> up -> 0.51° north", [3000, 0, 0], [3000, 0, 3000], [3000, 3000 * Math.sin(0.51 * RAD), 3000 + 3000 * Math.cos(0.51 * RAD)], [0, 1, 0]],
    ["level north -> up -> 0.51° east", [0, 3000, 0], [0, 3000, 3000], [3000 * Math.sin(0.51 * RAD), 3000, 3000 + 3000 * Math.cos(0.51 * RAD)], [1, 0, 0]],
  ] as const)("keeps all three legs aligned with a level segment below: %s", (_, p1, p2, p3, wantAbs) => {
    const m = plan(start(), leg(0, {
      size: RECT,
      elevationMm: 0,
      points: [
        { x: 0, y: 0, elevationMm: 0 },
        { x: p1[0], y: p1[1], elevationMm: p1[2] },
        { x: p2[0], y: p2[1], elevationMm: p2[2] },
        { x: p3[0], y: p3[1], elevationMm: p3[2] },
      ],
    }));
    if (typeof m === "string") throw new Error(m);
    expect(validateModel(m)).toEqual([]);
    for (const id of ["d-s1", "d-s2", "d-s3"]) {
      const seg = m.elements[id];
      if (seg?.kind !== "run_segment") throw new Error(`missing ${id}`);
      const got = absAxis(segmentWidthAxis(m.elements, seg));
      expect(got[0]).toBeCloseTo(wantAbs[0], 6);
      expect(got[1]).toBeCloseTo(wantAbs[1], 6);
      expect(got[2]).toBeCloseTo(wantAbs[2], 6);
    }
  });

  it("keeps all three legs aligned with a level segment above an upright-to-leaning transition", () => {
    const dy = 3000 * Math.sin(0.51 * RAD);
    const dz = 3000 * Math.cos(0.51 * RAD);
    const m = plan(start(), leg(0, {
      size: RECT,
      elevationMm: 0,
      points: [
        { x: 0, y: 0, elevationMm: 0 },
        { x: 0, y: 0, elevationMm: 3000 },
        { x: 0, y: dy, elevationMm: 3000 + dz },
        { x: 0, y: dy + 3000, elevationMm: 3000 + dz },
      ],
    }));
    if (typeof m === "string") throw new Error(m);
    expect(validateModel(m)).toEqual([]);
    // No spurious on-side transition should be inserted.
    expect(Object.values(m.elements).filter((el) => el.kind === "run_fitting" && el.fittingType === "transition")).toEqual([]);
    for (const id of ["d-s1", "d-s2", "d-s3"]) {
      const seg = m.elements[id];
      if (seg?.kind !== "run_segment") throw new Error(`missing ${id}`);
      expect(Math.abs(segmentWidthAxis(m.elements, seg).x)).toBeCloseTo(1, 6);
    }
  });

  it("keeps two leaning segments in the same plane aligned with the bend between them", () => {
    const dy = 3000 * Math.sin(1 * RAD);
    const dz = 3000 * Math.cos(1 * RAD);
    const m = plan(start(), leg(0, {
      size: RECT,
      elevationMm: 0,
      points: [
        { x: 0, y: 0, elevationMm: 0 },
        { x: 0, y: dy, elevationMm: dz },
        { x: 0, y: 0, elevationMm: 2 * dz },
      ],
    }));
    if (typeof m === "string") throw new Error(m);
    expect(validateModel(m)).toEqual([]);
    const s1 = m.elements["d-s1"];
    const s2 = m.elements["d-s2"];
    const elbow = Object.values(m.elements).find((el): el is RunFitting => el.kind === "run_fitting" && el.fittingType === "elbow");
    if (s1?.kind !== "run_segment" || s2?.kind !== "run_segment" || !elbow) throw new Error("missing run elements");
    expect(Math.abs(segmentWidthAxis(m.elements, s1).x)).toBeCloseTo(1, 6);
    expect(Math.abs(segmentWidthAxis(m.elements, s2).x)).toBeCloseTo(1, 6);
    const body = withPackSet(PACKS, () => fittingBody(m.elements, elbow));
    const rings = body.tubes[0]?.rings ?? [];
    expect(Math.abs(rings[0]!.a.x)).toBeCloseTo(250, 3);
    expect(Math.abs(rings.at(-1)!.a.x)).toBeCloseTo(250, 3);
  });

  it("handles two disagreeing level segments deterministically without cycles", () => {
    // Level east (width Y) -> upright -> 0.51° north; then manually join a level north (width X) at the top.
    const dy = 3000 * Math.sin(0.51 * RAD);
    const dz = 3000 * Math.cos(0.51 * RAD);
    const m = plan(start(), leg(0, {
      size: RECT,
      elevationMm: 0,
      points: [
        { x: 0, y: 0, elevationMm: 0 },
        { x: 3000, y: 0, elevationMm: 0 },
        { x: 3000, y: 0, elevationMm: 3000 },
        { x: 3000, y: dy, elevationMm: 3000 + dz },
      ],
    }));
    if (typeof m === "string") throw new Error(m);
    const topEnd = m.elements["d-s3"];
    if (topEnd?.kind !== "run_segment") throw new Error("missing top segment");
    // Attach a synthetic level-north segment + elbow at the top end so start and end disagree.
    const topCorner = topEnd.end;
    const topElbow: RunFitting = {
      id: "top-e" as RunFitting["id"],
      kind: "run_fitting",
      version: 0,
      authoredRev: {},
      domain: "duct",
      systemId: topEnd.systemId,
      levelId: topEnd.levelId,
      fittingType: "elbow",
      label: "90° elbow",
      position: topCorner,
      angleDeg: 90,
      ports: [
        { id: "a", position: topCorner, direction: { x: 0, y: -Math.sin(0.51 * RAD), z: -Math.cos(0.51 * RAD) }, size: RECT, link: { elementId: topEnd.id, port: "end" } },
        { id: "b", position: topCorner, direction: { x: 0, y: 1, z: 0 }, size: RECT, link: { elementId: "top-s" as RunSegment["id"], port: "start" } },
      ],
    };
    const topLevel: RunSegment = {
      ...topEnd,
      id: "top-s" as RunSegment["id"],
      start: topCorner,
      end: { x: topCorner.x, y: topCorner.y + 3000, z: topCorner.z },
      links: { start: { elementId: topElbow.id, port: "b" } },
      branches: [],
    };
    const elements = {
      ...m.elements,
      [topEnd.id]: { ...topEnd, links: { ...topEnd.links, end: { elementId: topElbow.id, port: "a" } } },
      [topElbow.id]: topElbow,
      [topLevel.id]: topLevel,
    };
    const uprightSeg = elements["d-s2"] as RunSegment;
    const leaningSeg = elements[topEnd.id] as RunSegment;
    // Start-side level-east (width Y) wins deterministically for both upright and leaning segments.
    expect(Math.abs(segmentWidthAxis(elements, uprightSeg).y)).toBeCloseTo(1, 6);
    expect(Math.abs(segmentWidthAxis(elements, leaningSeg).y)).toBeCloseTo(1, 6);
  });
});
