/**
 * @jest-environment node
 *
 * The pure roof framing engine (frameRoof), from planes and supports alone.
 * The base case is a 30 ft x 24 ft gable at 6/12 with 12 in. eaves, worked by
 * hand: 2x8 rafters (plumb depth 7.25 x sqrt(1.25) = 8.106 in.) at 16 in.,
 * 2x10 ridge board, walls 5.5 in. thick with outer faces on y = 0 and 288 in.
 * and tops giving a 2 in. heel. With the eave edge at y = -12 in. and the
 * underside there at z0, the underside over the wall's outer face is
 * z0 + 6 in., and the rafter's bottom there is z0 + 6 - 8.106 in.
 */
import { frameRoof, roofCutList, roofSchedule, sawnStock, type RoofFacetInput, type RoofFramingInput, type RoofSupportInput } from "../src";

type Vec2 = RoofFacetInput["outline"][number];

const IN = 25.4;
const P = (x: number, y: number): Vec2 => ({ x: x * IN, y: y * IN });
const stock = (s: string) => {
  const v = sawnStock(s);
  if (!v) throw new Error(s);
  return v;
};
const DV = 7.25 * Math.sqrt(1.25);
const Z0 = 100 * IN; // the underside at the eave edge
const RIDGE = 144;
const south: RoofFacetInput = { id: "f0", outline: [P(0, -12), P(360, -12), P(360, RIDGE), P(0, RIDGE)], plane: { at: P(0, -12), z: Z0, rise: { x: 0, y: 0.5 } } };
const north: RoofFacetInput = { id: "f1", outline: [P(0, RIDGE), P(360, RIDGE), P(360, 300), P(0, 300)], plane: { at: P(0, 300), z: Z0, rise: { x: 0, y: -0.5 } } };
/** A wall along x with its outer face on y = face, its inner face toward the ridge, and a flat top. */
const wall = (id: string, face: number, inward: 1 | -1, topIn: number): RoofSupportInput => ({
  id, footprint: inward === 1 ? [P(0, face), P(360, face), P(360, face + 5.5), P(0, face + 5.5)] : [P(0, face - 5.5), P(360, face - 5.5), P(360, face), P(0, face)],
  topAt: () => topIn * IN,
});
const heelTop = (heelIn: number) => Z0 / IN + 6 - DV + heelIn;
const base = (over: Partial<RoofFramingInput> = {}): RoofFramingInput => ({
  facets: [south, north], rafter: stock("2x8"), hip: null, ridge: { kind: "board", stock: stock("2x10"), postsAt: [], post: null, postBaseZ: null },
  spacingMm: 16 * IN, layoutFrom: "min", supports: [wall("wS", 0, 1, heelTop(2)), wall("wN", 288, -1, heelTop(2))], openings: [], blockingAtSupports: false, overrides: {}, toleranceMm: 13,
  ...over,
});
const codes = (r: ReturnType<typeof frameRoof>) => r.findings.map((f) => f.code);

describe("frameRoof", () => {
  it("lays out a gable by hand: count, seat, heel, span and cut length", () => {
    const r = frameRoof(base());
    expect(r.findings.filter((f) => f.severity === "error")).toEqual([]);
    const rafters = r.members.filter((m) => m.role === "rafter");
    // From 0.75 in. at 16 in. to 359.25 in.: 23 positions and one more at the far end, each side.
    expect(rafters).toHaveLength(48);
    const r1 = r.members.find((m) => m.key === "R1-f0");
    expect(r1?.a.x).toBeCloseTo(0.75 * IN, 0);
    expect(r1?.heelMm).toBeCloseTo(2 * IN, 3);
    // Seat: heel / slope = 4 in., inside the 5.5 in. wall.
    expect(r1?.bearingMm?.[0]).toBeCloseTo(4 * IN, 3);
    expect(r1?.overhangMm).toBeCloseTo(12 * IN, 3);
    // From the seat's centre (2 in.) to the ridge centreline (144 in.).
    expect(r1?.spanMm).toBeCloseTo(142 * IN, 3);
    // Eave edge to the ridge board's face (144 - 0.75 in.), along the slope.
    expect(r1?.lengthMm).toBeCloseTo((12 + 144 - 0.75) * Math.sqrt(1.25) * IN, 0);
    expect(r1?.bearsOn).toEqual(["wS", "RG1"]);
    expect(codes(r)).toEqual(expect.arrayContaining(["ridge-board-thrust", "long-piece"]));
  });

  it("gives every member the same key for the same roof, and keeps keys when one rafter changes", () => {
    const a = frameRoof(base()).members.map((m) => m.key);
    expect(frameRoof(base()).members.map((m) => m.key)).toEqual(a);
    const doubled = frameRoof(base({ overrides: { 5: { double: true }, 9: { skip: true } } })).members.map((m) => m.key);
    expect(doubled).toEqual(expect.arrayContaining(["R5-f0", "R5.2-f0", "R5.2-f1"]));
    expect(doubled).not.toContain("R9-f0");
    expect(doubled.filter((k) => !k.startsWith("R5.2") )).toEqual(a.filter((k) => !k.startsWith("R9-")));
  });

  it("bears only where the wall's top meets the rafter's seat", () => {
    // A wall top above the rafter's bottom at its outer face by more than the plumb depth leaves no seat: refused, in words.
    const high = frameRoof(base({ supports: [wall("wS", 0, 1, heelTop(8.5)), wall("wN", 288, -1, heelTop(2))] }));
    expect(high.findings.some((f) => f.code === "support-not-bearing" && /wS/.test(f.message))).toBe(true);
    expect(high.findings.some((f) => f.code === "missing-support")).toBe(true);
    // A wall top below the rafter's bottom does not reach it.
    const low = frameRoof(base({ supports: [wall("wS", 0, 1, heelTop(-1)), wall("wN", 288, -1, heelTop(2))] }));
    expect(low.findings.some((f) => f.code === "missing-support")).toBe(true);
    // A 0.2 in. heel at 6/12 is a 0.4 in. seat, under the 1/2 in. minimum: refused.
    const thin = frameRoof(base({ supports: [wall("wS", 0, 1, heelTop(0.2)), wall("wN", 288, -1, heelTop(2))] }));
    expect(thin.findings.some((f) => f.code === "missing-support" || f.code === "support-not-bearing")).toBe(true);
  });

  it("checks the ridge's depth against the rafters' plumb cut (IRC R802.3)", () => {
    const shallow = frameRoof(base({ ridge: { kind: "board", stock: stock("2x6"), postsAt: [], post: null, postBaseZ: null } }));
    expect(codes(shallow)).toContain("ridge-shallow");
    expect(codes(frameRoof(base()))).not.toContain("ridge-shallow");
  });

  it("refuses what it cannot frame, and assumes nothing", () => {
    // Flat.
    const flat = frameRoof(base({ facets: [{ ...south, plane: { ...south.plane, rise: { x: 0, y: 0 } } }] }));
    expect(codes(flat)).toContain("flat-roof");
    // An L-shaped (non-convex) plane.
    const l = frameRoof(base({ facets: [{ ...south, outline: [P(0, -12), P(360, -12), P(360, 60), P(180, 60), P(180, RIDGE), P(0, RIDGE)] }, north] }));
    expect(l.findings.some((f) => f.severity === "error")).toBe(true);
    expect(l.members).toEqual([]);
    // Two planes meeting in a valley: each falls toward their shared edge.
    const v1: RoofFacetInput = { id: "v1", outline: [P(0, 0), P(120, 0), P(120, 120)], plane: { at: P(0, 0), z: Z0, rise: { x: 0.5, y: 0 } } };
    const v2: RoofFacetInput = { id: "v2", outline: [P(0, 0), P(120, 120), P(0, 120)], plane: { at: P(0, 0), z: Z0, rise: { x: 0, y: 0.5 } } };
    expect(codes(frameRoof(base({ facets: [v1, v2] })))).toContain("valley");
    // A ridge without its stock, and a hip without its stock.
    expect(codes(frameRoof(base({ ridge: null })))).toContain("no-ridge");
  });

  it.each([0, 1, 180, 181])("does not cut a ridge at another post overlapping one already placed (%i inches)", (at) => {
    const r = frameRoof(base({ ridge: { kind: "beam", stock: stock("3-2x12"), postsAt: [0, 180 * IN, 360 * IN, at * IN], post: stock("6x6"), postBaseZ: 0 } }));
    expect(r.findings).toContainEqual(expect.objectContaining({ code: "post-overlap", incomplete: true }));
    expect(r.members.filter((m) => m.role === "post")).toHaveLength(3);
    const pieces = r.members.filter((m) => m.role === "ridge_beam");
    expect(pieces).toHaveLength(6);
    expect(pieces.every((m) => (m.spanMm ?? 0) > 4500)).toBe(true);
  });

  it("frames a ridge beam on posts, cut at the middle post, and states an overhang", () => {
    const r = frameRoof(base({ ridge: { kind: "beam", stock: stock("3-2x12"), postsAt: [2.75 * IN, 180 * IN, 357.25 * IN], post: stock("6x6"), postBaseZ: 0 } }));
    expect(r.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(r.members.filter((m) => m.role === "post")).toHaveLength(3);
    expect(r.members.filter((m) => m.role === "ridge_beam").map((m) => m.key)).toHaveLength(6);
    // The rafters hang on the beam: they bear on the wall and on RB1, with a span to its centreline.
    expect(r.members.find((m) => m.key === "R1-f0")?.bearsOn).toEqual(["wS", "RB1"]);
    const one = frameRoof(base({ ridge: { kind: "beam", stock: stock("3-2x12"), postsAt: [180 * IN], post: stock("6x6"), postBaseZ: 0 } }));
    expect(codes(one)).toContain("ridge-unsupported");
    const short = frameRoof(base({ ridge: { kind: "beam", stock: stock("3-2x12"), postsAt: [20 * IN, 340 * IN], post: stock("6x6"), postBaseZ: 0 } }));
    expect(codes(short)).toContain("ridge-overhang");
  });

  it("schedules and cuts by size, role and slope", () => {
    const r = frameRoof(base());
    const s = roofSchedule(r.members);
    expect(s.find((x) => x.role === "rafter")?.count).toBe(48);
    const cut = roofCutList(r.members);
    expect(cut.find((x) => x.role === "rafter")).toEqual(expect.objectContaining({ size: "2x8", count: 48, slope: 0.5 }));
  });
});
