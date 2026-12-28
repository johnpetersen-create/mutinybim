/**
 * @jest-environment node
 *
 * The cuts on a stick, against roof carpentry worked by hand. A 6/12 roof
 * rises atan(0.5) = 26.565 degrees; an equal-pitch hip runs at 45 degrees in
 * plan, so it rises 6 in 12 x sqrt(2), 19.471 degrees.
 */
import { floorPieceCuts, frameRoof, longSide, roofPieceCuts, sawnStock, wallPieceCuts, type FloorMember, type FramingMember, type RoofFacetInput, type RoofFramingInput, type RoofMember } from "../src";

type Vec2 = RoofFacetInput["outline"][number];
const IN = 25.4;
const P = (x: number, y: number): Vec2 => ({ x: x * IN, y: y * IN });
const stock = (s: string) => { const v = sawnStock(s); if (!v) throw new Error(s); return v; };
const Z0 = 100 * IN;
const RUN = 144;
const facet = (id: string, outline: Vec2[], at: Vec2, rise: Vec2): RoofFacetInput => ({ id, outline, plane: { at, z: Z0, rise } });
const south = facet("f0", [P(0, -12), P(360, -12), P(360, RUN), P(0, RUN)], P(0, -12), { x: 0, y: 0.5 });
const north = facet("f1", [P(0, RUN), P(360, RUN), P(360, 300), P(0, 300)], P(0, 300), { x: 0, y: -0.5 });
const wall = (id: string, face: number, inward: 1 | -1) => ({
  id, footprint: inward === 1 ? [P(0, face), P(360, face), P(360, face + 5.5), P(0, face + 5.5)] : [P(0, face - 5.5), P(360, face - 5.5), P(360, face), P(0, face)],
  topAt: () => Z0 + (6 - 7.25 * Math.sqrt(1.25) + 2) * IN,
});
const base: RoofFramingInput = {
  facets: [south, north], rafter: stock("2x8"), hip: null, ridge: { kind: "board", stock: stock("2x10"), postsAt: [], post: null, postBaseZ: null },
  spacingMm: 16 * IN, layoutFrom: "min", supports: [wall("wS", 0, 1), wall("wN", 288, -1)], openings: [], blockingAtSupports: false, overrides: {}, toleranceMm: 13,
};
const cutsOf = (input: RoofFramingInput) => {
  const { members } = frameRoof(input);
  const ctx = { members: new Map(members.map((m) => [m.key, m])), planes: input.facets };
  return (m: RoofMember) => roofPieceCuts(m, ctx);
};
const THETA = Math.atan(0.5);

describe("a common rafter", () => {
  const cut = cutsOf(base);
  const r = frameRoof(base).members.find((m) => m.key === "R1-f0")!;
  const c = cut(r);
  it("is plumb at both ends, marked at the roof's pitch with the saw upright", () => {
    for (const e of c.ends) { expect(e.kind).toBe("plumb"); expect(e.faceDeg).toBeCloseTo(26.565, 2); expect(e.tiltDeg).toBeCloseTo(0, 6); }
  });
  it("needs more stick than its length: depth x tan(pitch), 7.25 x 0.5 = 3.625 in.", () => {
    expect(c.topMm).toBeCloseTo(r.lengthMm, 1);
    expect(c.longMm).toBeCloseTo(r.lengthMm, 1);
    expect(c.stickMm - r.lengthMm).toBeCloseTo(3.625 * IN, 0);
  });
  it("seats on the plate: a 2 in. heel at the wall's face gives a 4 in. seat", () => {
    expect(c.seats).toHaveLength(1);
    const [s] = c.seats;
    expect(s!.on).toBe("wS");
    expect(s!.heelMm).toBeCloseTo(2 * IN, 0);
    expect(s!.seatMm).toBeCloseTo(4 * IN, 0);
    // 12 in. out from the wall, along the slope.
    expect(s!.atMm).toBeCloseTo(12 * Math.sqrt(1.25) * IN, 0);
    expect(s!.overPlumbMm).toBeCloseTo((7.25 * Math.sqrt(1.25) - 2) * IN, 0);
    expect(s!.overSquareMm).toBeCloseTo((7.25 - 2 * Math.cos(THETA)) * IN, 0);
    // The notch's own corners: the heel is plumb and the seat level once the rafter is raised.
    const level = (q: Vec2) => q.x * Math.sin(THETA) + q.y * Math.cos(THETA);
    const plumb = (q: Vec2) => q.x * Math.cos(THETA) - q.y * Math.sin(THETA);
    const [a, b, d] = c.side.slice(1, 4) as [Vec2, Vec2, Vec2];
    expect(plumb(a)).toBeCloseTo(plumb(b), 6);
    expect(level(b)).toBeCloseTo(level(d), 6);
    expect(level(b) - level(a)).toBeCloseTo(2 * IN, 0);
    expect(d.y).toBeCloseTo(-c.depthMm, 3);
  });
});

describe("a hip roof of one pitch", () => {
  // 360 x 288 in. of walls with 12 in. eaves: hips from the corners to a ridge from x = 144 to 216.
  const A = P(-12, -12), B = P(372, -12), C = P(372, 300), D = P(-12, 300), E = P(144, RUN), F = P(216, RUN);
  const facets = [facet("f0", [A, B, F, E], A, { x: 0, y: 0.5 }), facet("f1", [C, D, E, F], C, { x: 0, y: -0.5 }), facet("f2", [D, A, E], D, { x: 0.5, y: 0 }), facet("f3", [B, C, F], B, { x: -0.5, y: 0 })];
  const box = (id: string, a: Vec2, c: Vec2) => ({ id, footprint: [a, { x: c.x, y: a.y }, c, { x: a.x, y: c.y }], topAt: () => Z0 + (6 - 7.25 * Math.sqrt(1.25) + 2) * IN });
  const walls = [box("wS", P(0, 0), P(360, 5.5)), box("wN", P(0, 282.5), P(360, 288)), box("wW", P(0, 0), P(5.5, 288)), box("wE", P(354.5, 0), P(360, 288))];
  const input: RoofFramingInput = { ...base, facets, hip: stock("2x10"), supports: walls };

  const members = frameRoof(input).members;
  const cut = cutsOf(input);
  const jacks = members.filter((m) => m.role === "jack_rafter" && m.bearsOn?.[1]);
  const hips = members.filter((m) => m.role === "hip_rafter");
  it("cuts each jack's cheek at the pitch with the saw at 45 degrees", () => {
    expect(jacks.length).toBeGreaterThan(8);
    for (const j of jacks) {
      const e = cut(j).ends[1];
      expect(e.kind).toBe("cheek");
      expect(e.faceDeg).toBeCloseTo(26.565, 2);
      expect(e.tiltDeg).toBeCloseTo(45, 2);
      expect(["left", "right"]).toContain(longSide(e, false));
      // Long point to short: 1.5 in. x tan 45 in plan, along the slope.
      const c = cut(j);
      expect(Math.abs(c.edge[0]!.x - c.edge[2]!.x)).toBeCloseTo(1.5 * Math.sqrt(1.25) * IN, 1);
    }
    expect(new Set(jacks.map((j) => longSide(cut(j).ends[1], false)))).toEqual(new Set(["left", "right"]));
  });
  it("puts the cheek on the hip's face", () => {
    for (const j of jacks.slice(0, 6)) {
      const hip = members.find((m) => m.key === j.bearsOn?.[1])!;
      const c = cut(j);
      const run = Math.hypot(j.b.x - j.a.x, j.b.y - j.a.y);
      const dir = { x: (j.b.x - j.a.x) / run, y: (j.b.y - j.a.y) / run };
      const off = (s: number, t: number) => { const p = { x: j.a.x + dir.x * s * Math.cos(THETA) - dir.y * t, y: j.a.y + dir.y * s * Math.cos(THETA) + dir.x * t }; const l = Math.hypot(hip.b.x - hip.a.x, hip.b.y - hip.a.y); return Math.abs((p.x - hip.a.x) * (hip.b.y - hip.a.y) - (p.y - hip.a.y) * (hip.b.x - hip.a.x)) / l; };
      for (const q of c.edge.slice(0, 3)) expect(off(q.x, q.y)).toBeCloseTo(0.75 * IN, 2);
    }
  });
  it("marks the hip at 6 in 17, tilts its cheeks at 45 degrees and backs it", () => {
    expect(hips).toHaveLength(4);
    for (const h of hips) {
      const c = cut(h);
      expect(c.ends[0].kind).toBe("double_cheek");
      expect(c.ends[0].faceDeg).toBeCloseTo(19.471, 2);
      expect(c.ends[0].tiltDeg).toBeCloseTo(45, 2);
      // The two sides stand sin(45) x 0.5 x 0.75 in. over the roofs beside it.
      expect(c.backing!.dropMm).toBeCloseTo(0.75 * 0.5 * Math.SQRT1_2 * IN, 3);
      for (const d of c.backing!.deg) expect(d).toBeCloseTo((Math.acos((0.25 * 0.5 + 1) / (Math.sqrt(1.125) * Math.sqrt(1.25))) * 180) / Math.PI, 3);
    }
  });
});

describe("walls and floors", () => {
  const stud = (over: Partial<FramingMember>): FramingMember => ({ key: "S1", role: "stud", size: "2x6", u0: 0, u1: 1.5 * IN, v0: 0, v1: 5.5 * IN, z0: 0, z1: 92.625 * IN, lengthMm: 92.625 * IN, ...over }) as FramingMember;
  it("cuts a stud square, and a raked one to its long point", () => {
    const c = wallPieceCuts(stud({}));
    expect(c.ends.map((e) => e.kind)).toEqual(["square", "square"]);
    expect(c.stickMm).toBeCloseTo(92.625 * IN, 6);
    const r = wallPieceCuts(stud({ tops: [100 * IN, 100.75 * IN], lengthMm: 100.75 * IN }));
    expect(r.ends[1].tiltDeg).toBeCloseTo(26.565, 2);
    expect(r.stickMm).toBeCloseTo(100.75 * IN, 3);
    expect(r.longMm).toBeCloseTo(100.75 * IN, 3);
  });
  it("cuts a rim that follows an angled edge at its corner", () => {
    // 100 in. on its outside, mitred at 45 degrees where it meets the next one.
    const m = { key: "RM1", role: "rim_joist", size: "2x10", lengthMm: 100 * IN, u0: 0, u1: 100 * IN, v0: 0, v1: 1.5 * IN, z0: 0, z1: 9.25 * IN, corners: [P(0, 0), P(100, 0), P(98.5, 1.5), P(0, 1.5)] } as unknown as FloorMember;
    const c = floorPieceCuts(m);
    expect(c.ends[0].kind).toBe("square");
    expect(c.ends[1].kind).toBe("angled");
    expect(c.ends[1].tiltDeg).toBeCloseTo(45, 2);
    expect(c.stickMm).toBeCloseTo(100 * IN, 3);
    expect(c.widthMm).toBeCloseTo(1.5 * IN, 3);
  });
});
