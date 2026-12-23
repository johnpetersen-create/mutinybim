/**
 * @jest-environment node
 *
 * A part's plan symbol for an outline pushed along its own direction (`primitivePlanSymbol`, an `oriented_extrusion`,
 * such as a roof plate pushed square to its slope): an outline with an inside corner draws that corner, where the hull
 * of its corners cut straight across it. A convex outline draws exactly as before. Anything the joined outline can't
 * be drawn as (a hole, too many corners to thin safely, an end seen edge-on) falls back to the hull, never to nothing.
 *
 * Fails before the fix: the L-shaped plate's symbol was its hull.
 */
import { primitivePlanSymbol, type PartPrimitive } from "../src";
import { outlineProblem } from "../src/placement/outline-union";

type Ring = readonly (readonly [number, number])[];
/** Pushed square to a roof sloped 0.75 (36.9°) up along y: in plan the outline is 0.8 as deep, and the far end 0.6 of the height towards -y. */
const SLOPE: [number, number, number] = [0, -0.6, 0.8];

function symbolOf(profile: Ring, axis: readonly [number, number, number] = SLOPE, height = 200): Ring {
  const s = primitivePlanSymbol({ kind: "oriented_extrusion", profile: profile.map(([a, b]) => [a, b]), z: 0, height, axis: [...axis], material: "concrete" } as PartPrimitive);
  if (s.kind !== "polyline") throw new Error(s.kind);
  return s.points.map(([x, y]) => [Number(x), Number(y)] as const);
}

/** The code before: the convex hull of both ends' corners, thinned to 64. Kept here to prove convex outlines are unchanged. */
function hullBefore(profile: Ring, axis: readonly [number, number, number], height: number): Ring {
  const l = Math.hypot(...axis);
  const along = axis.map((v) => v / l) as [number, number, number];
  const plan = Math.hypot(along[0], along[1]);
  const across = plan > 1e-12 ? [-along[1] / plan, along[0] / plan, 0] : [1, 0, 0];
  const up = [along[1] * across[2]! - along[2] * across[1]!, along[2] * across[0]! - along[0] * across[2]!, along[0] * across[1]! - along[1] * across[0]!];
  const pts = [0, height].flatMap((t) => profile.map(([u, v]) => ({ x: t * along[0] + u * across[0]! + v * up[0]!, y: t * along[1] + u * across[1]! + v * up[1]! })));
  const r = (v: number) => Math.round(v * 1e6) / 1e6 + 0;
  const sorted = [...new Map(pts.map((p) => [`${r(p.x)},${r(p.y)}`, { x: r(p.x), y: r(p.y) }])).values()].sort((a, b) => a.x - b.x || a.y - b.y);
  const turn = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list: typeof sorted) => {
    const out: typeof sorted = [];
    for (const p of list) {
      while (out.length >= 2 && turn(out[out.length - 2]!, out[out.length - 1]!, p) <= 0) out.pop();
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(sorted), ...half([...sorted].reverse())].map((p) => [p.x, p.y] as const);
}

const simple = (ring: Ring) => outlineProblem(ring.map(([x, y]) => ({ x, y }))) === null;
const L: Ring = [[0, 0], [4000, 0], [4000, 1500], [1500, 1500], [1500, 3000], [0, 3000]];

describe("the plan outline of an outline pushed along its own direction", () => {
  it("a convex outline draws exactly as before, whatever way it is pushed", () => {
    const hexagon: Ring = Array.from({ length: 6 }, (_, i) => [1000 * Math.cos((i * Math.PI) / 3), 1000 * Math.sin((i * Math.PI) / 3)] as const);
    for (const profile of [[[0, 0], [4000, 0], [4000, 3000], [0, 3000]] as Ring, hexagon]) {
      for (const axis of [SLOPE, [0.3, 0.2, 0.93], [1, 0, 0]] as const) expect(symbolOf(profile, axis)).toEqual(hullBefore(profile, axis, 200));
    }
  });

  it("an L-shaped plate on a slope draws its inside corner, not the hull across it", () => {
    const got = symbolOf(L);
    expect(got).toContainEqual([1500, 1200]);
    expect(simple(got)).toBe(true);
    expect(hullBefore(L, SLOPE, 200)).not.toContainEqual([1500, 1200]);
  });

  it("an outline whose sweep closes a pocket off (a hole in plan) draws the hull", () => {
    // A C with a 200 mm mouth, pushed 400 mm across it in plan: the far end shuts the mouth and leaves the pocket enclosed.
    const c: Ring = ([[0, 0], [3000, 0], [3000, 2300], [2500, 2300], [2500, 500], [500, 500], [500, 2500], [3000, 2500], [3000, 3000], [0, 3000]] as const).map(([x, y]) => [x, y / 0.8] as const);
    expect(symbolOf(c, SLOPE, 400 / 0.6)).toEqual(hullBefore(c, SLOPE, 400 / 0.6));
  });

  it("an end seen edge-on, or a push too short to cover anything, still draws, and never throws", () => {
    // Pushed level: the outline stands upright and is seen edge-on from above.
    expect(symbolOf(L, [1, 0, 0])).toEqual([[0, 0], [200, 0], [200, 4000], [0, 4000]]);
    const thin = symbolOf(L, SLOPE, 1e-6);
    expect(thin.length).toBeGreaterThanOrEqual(3);
    expect(simple(thin)).toBe(true);
  });

  /** A star of `points` points, 3000 out and 1500 in: every other corner an inside one. */
  const star = (points: number): Ring => Array.from({ length: points * 2 }, (_, i) => {
    const r = i % 2 ? 1500 : 3000;
    return [r * Math.cos((i * Math.PI) / points), r * Math.sin((i * Math.PI) / points)] as const;
  });
  const insideCorners = (ring: Ring) => ring.filter(([x, y]) => Math.hypot(x, y / 0.8) < 2000).length;

  it("just under 64 corners: drawn as joined, every inside corner kept", () => {
    // 21 points: the joined outline has 61 corners.
    const got = symbolOf(star(21));
    expect(got).toHaveLength(61);
    expect(simple(got)).toBe(true);
    expect(insideCorners(got)).toBeGreaterThanOrEqual(21);
  });

  it("just over 64 corners: thinned to 64, still a simple outline with its inside corners", () => {
    // 22 points: the joined outline has 66 corners.
    const got = symbolOf(star(22));
    expect(got).toHaveLength(64);
    expect(simple(got)).toBe(true);
    expect(insideCorners(got)).toBeGreaterThan(0);
  });

  const areaOf = (ring: Ring) => Math.abs(ring.reduce((sum, [x, y], i) => { const [u, v] = ring[(i + 1) % ring.length]!; return sum + x * v - u * y; }, 0)) / 2;
  const star12: Ring = Array.from({ length: 24 }, (_, i) => [(i % 2 ? 1500 : 3000) * Math.cos((i * Math.PI) / 12), (i % 2 ? 1500 : 3000) * Math.sin((i * Math.PI) / 12)] as const);

  it("a star pushed so little that its ends sit a hair apart in plan draws the whole star, never less", () => {
    // Pushed 200 along an axis leaning 0.00001 to 0.0001: the two ends lie 0.002 to 0.02 mm apart in plan.
    for (const lean of [1e-5, 3e-5, 4e-5, 5e-5, 7e-5, 1e-4]) {
      const got = symbolOf(star12, [lean, 0, 1]);
      expect(simple(got)).toBe(true);
      expect(areaOf(got)).toBeGreaterThanOrEqual(areaOf(star12) * (1 - 1e-6));
    }
  });

  it("an outline with a doubled corner, on an ordinary slope, never draws less than its end", () => {
    // The corner at (4000, 1500) given twice, 0.002 mm apart: an end of it is still the L, 0.8 as deep in plan.
    const doubled: Ring = [[0, 0], [4000, 0], [4000, 1500], [4000, 1500.002], [1500, 1500], [1500, 3000], [0, 3000]];
    for (const axis of [SLOPE, [0.3, 0.2, 0.93], [0, -0.2, 0.98]] as const) {
      // Where the join can't be trusted this is the hull, as before, which may keep the doubled corner as main does.
      const got = symbolOf(doubled, axis);
      // An end's area in plan: the profile's, times how much its plane faces up (the axis's own up part).
      expect(areaOf(got)).toBeGreaterThanOrEqual(areaOf(doubled) * (axis[2] / Math.hypot(...axis)) * (1 - 1e-6) - 1);
    }
  });
  it("a gear-like outline whose corners 5 and 6 are one point, on a steep lean, draws at least its end", () => {
    // Found by review: the joined outline covered 2.6 % of the shape; it now draws the hull.
    const profile: Ring = [[1351.0530255790545, 0], [1796.1033214043389, 1304.9454476919334], [540.8084441808311, 1664.4372454207057], [-321.4849100848118, 989.4288152182922], [-1017.5695780427675, 739.3075736525409], [-1017.5665780427674, 739.3095736525408], [-991.8890339724785, 1.2147137305637562e-13], [-1100.7563816925608, -799.7463242729469], [-710.2872315254665, -2186.039319131715], [299.01973682541245, -920.2881213180494], [1350.9423642125316, -981.5170804845122]];
    const axis = [0.21206018314751937, -0.00993363734338335, 0.9772061203106388] as const;
    const got = symbolOf(profile, axis, 132.74056250229478);
    expect(areaOf(got)).toBeGreaterThanOrEqual(areaOf(profile) * (axis[2] / Math.hypot(...axis)) * (1 - 1e-6) - 1);
  });
});
