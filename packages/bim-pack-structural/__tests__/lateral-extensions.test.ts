import { diaphragmConditions, diaphragmOpenings, ftaoDeflection, ftaoWall, solveStoryCase, wallAdjustments, wallCapacity, wallConditions, wallDeflection, type SdpwsDiaphragm, type SdpwsWall, type StoryCaseInput, type StoryLine } from "../src/lateral";
import { lateralDiaphragmsSchema } from "../src/lateral/lateral-settings";
import { sdpwsDiaphragmSchema, sdpwsWallSchema } from "../src/lateral/sdpws";

const FT = 304.8;
const source = "SAMPLE";
const rect = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0 * FT, y: y0 * FT }, { x: x1 * FT, y: y0 * FT }, { x: x1 * FT, y: y1 * FT }, { x: x0 * FT, y: y1 * FT }];
const line = (id: string, dir: "x" | "y", at: number, k = 1): StoryLine => ({ id, dir, position: at * FT, stiffness: k });

describe("a diaphragm beside an opening", () => {
  // 40 ft along x, 30 ft across, lines at y = 0 and 30, 6,000 lb at y = 25: 1,000 lb of shear from 0 to 25.
  const input: StoryCaseInput = { diaphragmId: "D", shape: { outline: rect(0, 0, 40, 30), holes: [rect(15, 5, 25, 15)] }, distribution: "flexible", lines: [line("A", "x", 0), line("B", "x", 30)], stated: null, accidentalMoment: 0, points: [{ dir: "x", position: 25 * FT, force: 6000, from: "above" }] };
  it("carries the shear on what is left, and ties the corners", () => {
    const [o] = diaphragmOpenings(input, solveStoryCase(input).lineForces, "x");
    // 1,000 lb over 40 - 10 = 30 ft, and that over half of 10 ft.
    expect((o?.shear ?? 0) * FT).toBeCloseTo(33.333, 2);
    expect(o?.tie).toBeCloseTo(166.67, 1);
    expect(o?.netMm).toBeCloseTo(30 * FT, 0);
  });
  it("reads the far side of an opening the load steps over", () => {
    const past = { ...input, shape: { ...input.shape, holes: [rect(15, 20, 25, 28)] } };
    // Past y = 25 the shear is 5,000 lb.
    expect((diaphragmOpenings(past, solveStoryCase(past).lineForces, "x")[0]?.shear ?? 0) * FT).toBeCloseTo(5000 / 30, 1);
  });
});

it("takes three semi-rigid diaphragms at most", () => {
  const d = (id: string) => ({ id, distribution: "semi_rigid", forces: {} });
  expect(lateralDiaphragmsSchema.safeParse(["a", "b", "c"].map(d)).success).toBe(true);
  expect(lateralDiaphragmsSchema.safeParse(["a", "b", "c", "d"].map(d)).success).toBe(false);
});

const panel: SdpwsWall = { panel: "15/32 sheathing", thicknessIn: 0.469, nail: { size: "8d common", edgeIn: 6, fieldIn: 12 }, blocked: true, studSpacingIn: 16, edgeFramingIn: 2, g: { value: 0.5, source }, nominal: { plf: 700, source }, ga: { kipsPerIn: 19, source }, chord: { areaIn2: 16.5, ePsi: 1_600_000, source }, anchorSlip: { in: 0.128, atLb: 2145, source } };

describe("force transfer round openings: APA T555's deflection", () => {
  it("averages every pier, pushed each way", () => {
    // T555's worked wall: 5,357 lb, 8 ft high, piers of 4, 4 and 3.5 ft, sheathing 4 ft high under the openings.
    const r = ftaoDeflection(panel, { hFt: 8, sillFt: 4, piers: [{ bFt: 4, vPlf: 481 }, { bFt: 4, vPlf: 554 }, { bFt: 3.5, vPlf: 348 }] });
    expect(r.ok && r.total).toBeCloseTo(0.352, 2);
    const own = (v: number, h: number, b: number) => { const d = wallDeflection(panel, { vPlf: v, hFt: h, bFt: b }); return d.ok ? d.total : 0; };
    expect(own(481, 8, 4)).toBeCloseTo(0.68, 2);
    expect(own(554, 4, 4)).toBeCloseTo(0.252, 2);
    expect(own(348, 8, 3.5)).toBeCloseTo(0.542, 2);
  });
  it("needs the uplift the slip is for", () => {
    const r = ftaoDeflection({ ...panel, anchorSlip: { in: 0.128, source } }, { hFt: 8, sillFt: 4, piers: [{ bFt: 4, vPlf: 481 }, { bFt: 4, vPlf: 554 }] });
    expect(!r.ok && r.missing.join()).toMatch(/atLb/);
  });
  it("gives the piers' shears the method already finds", () => {
    const w = ftaoWall(19.5, 8, [{ u0: 4, u1: 8, sill: 4, head: 6.67 }, { u0: 12, u1: 16, sill: 4, head: 6.67 }], true);
    // Every pier's shear times its length is the wall's force.
    expect(w.ok && w.piers.reduce((t, p) => t + p.shear * (p.u1 - p.u0), 0)).toBeCloseTo(1, 6);
  });
});

describe("gypsum board walls (SDPWS 4.3.7.5)", () => {
  const board = (o: Partial<SdpwsWall> = {}): SdpwsWall => ({ panel: "1/2 gypsum wallboard", thicknessIn: 0.5, nail: { size: "5d cooler", edgeIn: 7, fieldIn: 7 }, blocked: false, gypsum: { endJointsStaggered: true, edgeDistanceIn: 0.375 }, studSpacingIn: 16, edgeFramingIn: 2, g: { value: 0.42, source }, nominal: { plf: 200, source }, ga: { kipsPerIn: 6, source }, ...o });
  it("takes its table row as it stands: no factor for wood, none for blocking", () => {
    const c = wallCapacity(board(), { basis: "asd", kind: "wind", aspect: 1, sharesLine: false });
    expect(c.ok && c.plf).toBeCloseTo(100, 6);
    expect(sdpwsWallSchema.safeParse(board()).success).toBe(true);
    expect(sdpwsWallSchema.safeParse({ ...board(), gypsum: undefined }).success).toBe(false);
  });
  it("holds it to 1.5:1 unblocked and 2:1 blocked, and to SDC A to D", () => {
    expect(wallAdjustments(board(), 1.6, false).ok).toBe(false);
    expect(wallAdjustments(board({ blocked: true }), 1.6, false, { kind: "wind" }).ok).toBe(true);
    expect(wallAdjustments(board({ blocked: true }), 2.1, false, { kind: "wind" }).ok).toBe(false);
    const quake = (sdc: string | null) => wallCapacity(board(), { basis: "asd", kind: "seismic", aspect: 1, sharesLine: false, sdc });
    const d = quake("D");
    expect(d.ok && d.plf).toBeCloseTo(200 / 2.8, 6);
    expect(quake("E").ok).toBe(false);
    expect(quake(null).ok).toBe(false);
    expect(wallAdjustments(board(), 1, false, { whole: true }).ok).toBe(false);
  });
  it("adds two gypsum faces as like faces, never by the panel rule for wind", () => {
    const both = board({ otherFace: { kind: "gypsum_wallboard", panel: "1/2 gypsum wallboard", blocked: false, nominal: { plf: 150, source }, ga: { kipsPerIn: 5, source } } });
    // min(200/6, 150/5) x 11 = 330.
    const c = wallAdjustments(both, 1, false, { kind: "wind" });
    expect(c.ok && c.nominal).toBeCloseTo(330, 6);
  });
  it("asks for staggered joints and 3/8 in to the edge", () => {
    expect(wallConditions(board(), { heightFt: 8, sdc: "D" })).toEqual([]);
    expect(wallConditions(board({ gypsum: { endJointsStaggered: false, edgeDistanceIn: 0.25 } }), { heightFt: 8, sdc: "D" }).map((c) => c.code)).toEqual(["gypsum-joints", "gypsum-edge"]);
  });
});

describe("a high-load diaphragm (SDPWS 4.2.8.1.2)", () => {
  const deck = (o = {}, h = {}): SdpwsDiaphragm => ({ panel: "19/32 sheathing", thicknessIn: 0.594, nail: { size: "10d common", edgeIn: 2.5, fieldIn: 12 }, blocked: true, framingSpacingIn: 24, edgeFramingIn: 3, g: { value: 0.5, source }, nominal: { x: { plf: 1800, source } }, highLoad: { nailLines: 2, linesEvenAndStaggered: true, edgeDistanceIn: 0.375, framingDepthIn: 10, boundaryFramingIn: 3, fullPanels: true, ...h }, ...o });
  it("checks its own conditions in place of the ordinary ones", () => {
    expect(diaphragmConditions(deck(), "x")).toEqual([]);
    expect(diaphragmConditions(deck({ edgeFramingIn: 2 }), "x").map((c) => c.section)).toEqual(["4.2.8.1.2(5)"]);
    expect(diaphragmConditions(deck({ framingSpacingIn: 36 }), "x").map((c) => c.section)).toEqual(["4.2.8.1.2(2)"]);
    expect(diaphragmConditions(deck({}, { fullPanels: false, linesEvenAndStaggered: false, framingDepthIn: 2, boundaryFramingIn: 2 }), "x").map((c) => c.code)).toEqual(["panel-size", "nail-lines", "framing-depth", "edge-framing"]);
    expect(sdpwsDiaphragmSchema.safeParse(deck({ blocked: false })).success).toBe(false);
  });
});
