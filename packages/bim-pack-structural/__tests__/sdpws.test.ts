/**
 * @jest-environment node
 *
 * SDPWS 2021 wood structural panel shear walls and diaphragms, by hand. Nominal unit shears here are the figures of
 * AWC's published worked example or plain test numbers; no table of the standard is held in the code.
 */
import { anchorConditions, aspectFactor, combineFaces, notRectangular, designFactor, diaphragmCapacity, diaphragmConditions, diaphragmDeflection, lineShares, unblockedFactor, wallCapacity, wallConditions, wallDeflection, tabulatedNominal, type SdpwsAnchorBolts, type SdpwsDiaphragm, type SdpwsWall } from "../src/lateral";

const src = "test: SDPWS-2021 Table 4.3A";
const wall = (o: Partial<SdpwsWall> = {}): SdpwsWall => ({
  panel: "wood structural panel sheathing", thicknessIn: 15 / 32, nail: { size: "8d common", edgeIn: 3, fieldIn: 12 }, blocked: true, studSpacingIn: 16, edgeFramingIn: 3,
  g: { value: 0.42, source: "NDS Table 12.3.3A, SPF" }, nominal: { plf: 1370, source: src }, ...o,
});
const deck = (o: Partial<SdpwsDiaphragm> = {}): SdpwsDiaphragm => ({
  panel: "wood structural panel sheathing", thicknessIn: 15 / 32, nail: { size: "8d common", edgeIn: 6, fieldIn: 12 }, blocked: false, framingSpacingIn: 24,
  g: { value: 0.5, source: "NDS Table 12.3.3A, DF-L" }, nominal: { x: { plf: 670, ga: 6, source: "test: Table 4.2C" } }, ...o,
});
const cap = (w: SdpwsWall, at: Partial<Parameters<typeof wallCapacity>[1]> = {}) => {
  const c = wallCapacity(w, { basis: "asd", kind: "wind", aspect: 1, sharesLine: false, ...at });
  if (!c.ok) throw new Error(c.why);
  return c.plf;
};

describe("shear wall capacity", () => {
  it("reproduces the published multiple-shear-wall example: 1370 plf, SPF, wind, ASD = 630 plf", () => {
    // WoodWorks, Calculating the Capacity of Multiple Shear Walls in a Line: 1370 x 0.92 / 2.0 = 630.2.
    expect(cap(wall())).toBeCloseTo(630.2, 1);
  });
  it("wind and seismic, ASD and LRFD, each its own factor (4.1.4)", () => {
    const w = wall({ g: { value: 0.5, source: "test G" }, nominal: { plf: 1000, source: src } });
    expect(cap(w)).toBeCloseTo(500, 9);
    expect(cap(w, { kind: "seismic" })).toBeCloseTo(1000 / 2.8, 9);
    expect(cap(w, { basis: "strength" })).toBeCloseTo(800, 9);
    expect(cap(w, { basis: "strength", kind: "seismic" })).toBeCloseTo(500, 9);
    expect(designFactor("asd", "seismic").value).not.toBeCloseTo(designFactor("asd", "wind").value, 2);
  });
  it("denser framing never raises the table value", () => {
    expect(cap(wall({ g: { value: 0.55, source: "test G" } }))).toBeCloseTo(685, 9);
  });
  it("aspect ratio: none to 2:1, 1.25 - 0.125 h/b alone, 2b/h in a line, refused past 3.5:1", () => {
    expect(aspectFactor(2, false)).toBeNull();
    expect(aspectFactor(3.5, false)?.value).toBeCloseTo(0.8125, 9);
    expect(aspectFactor(2.5, true)?.value).toBeCloseTo(0.8, 9);
    expect(wallCapacity(wall(), { basis: "asd", kind: "wind", aspect: 3.51, sharesLine: false })).toMatchObject({ ok: false, why: expect.stringContaining("Table 4.3.3") });
  });
  it("10d nails need the hold-down's face; inside costs 8%", () => {
    const w = wall({ nail: { size: "10d common", edgeIn: 4, fieldIn: 12 }, g: { value: 0.5, source: "test G" } });
    expect(wallCapacity(w, { basis: "asd", kind: "wind", aspect: 1, sharesLine: false })).toMatchObject({ ok: false, why: expect.stringContaining("holdDownFace") });
    expect(cap({ ...w, holdDownFace: "inside" })).toBeCloseTo((1370 * 0.92) / 2, 6);
    expect(cap({ ...w, holdDownFace: "outside" })).toBeCloseTo(685, 6);
  });
  it("unblocked: the factor by the next greater stud spacing, none past 24 in, and 2:1 at most", () => {
    expect(unblockedFactor(12, 6)?.value).toBe(1);
    expect(unblockedFactor(16, 12)?.value).toBe(0.6);
    expect(unblockedFactor(19.2, 6)?.value).toBe(0.6);
    expect(unblockedFactor(24, 12)?.value).toBe(0.4);
    expect(unblockedFactor(25, 6)).toBeNull();
    expect(wallCapacity(wall({ blocked: false }), { basis: "asd", kind: "wind", aspect: 2.1, sharesLine: false }).ok).toBe(false);
  });
  it("a line shares its force by capacity, the narrow wall reduced by 2b/h", () => {
    const seg = (id: string, ft: number) => ({ id, typeId: "SW", counted: true, lengthMm: ft * 304.8, effectiveMm: ft * 304.8, aspect: 10 / ft }) as never;
    const line = { segments: [seg("a", 4), seg("b", 9)], countedLengthMm: 13 * 304.8 };
    const by = lineShares(line, () => ({ sdpws: wall() }), true);
    // 0.8 x 4 = 3.2 against 9: 3.2 / 12.2 of the 6,325 lb line force is 1,659 lb.
    expect((by.get("a") ?? 0) * 6325).toBeCloseTo(1659.0, 0);
    // Without the SDPWS record it falls back to length.
    expect(lineShares(line, () => ({ sdpws: wall() }), false).get("a")).toBeCloseTo(4 / 13, 9);
  });
});

describe("sheathed on both faces (4.3.5.4)", () => {
  const G5 = { value: 0.5, source: "test G" };
  const ga = (kipsPerIn: number) => ({ kipsPerIn, source: src });
  const one = (o: Partial<SdpwsWall> = {}) => wall({ g: G5, nominal: { plf: 1000, source: src }, ga: ga(15), ...o });
  const panels = (plf: number, k: number | null, o: object = {}): SdpwsWall["otherFace"] => ({ kind: "wood_structural_panel", panel: "WSP sheathing", thicknessIn: 15 / 32, nail: { size: "8d common", edgeIn: 6, fieldIn: 12 }, blocked: true, nominal: { plf, source: src }, ...(k ? { ga: ga(k) } : {}), ...o });
  const gypsum = (plf: number, o: object = {}): SdpwsWall["otherFace"] => ({ kind: "gypsum_wallboard", panel: "1/2 in gypsum wallboard", blocked: true, nominal: { plf, source: "test: Table 4.3C" }, ga: ga(6), ...o });

  it("the same face twice is twice one face", () => {
    expect(cap(one({ otherFace: panels(1000, 15) }))).toBeCloseTo(1000, 9);
  });
  it("like faces rack together: Kmin x Ga(c), not the plain sum", () => {
    // 1000/15 = 66.67, 600/10 = 60: 60 x 25 = 1500, not 1600. ASD wind: 750.
    const w = one({ otherFace: panels(600, 10) });
    expect(combineFaces(w, 1000, 600, "wind")).toMatchObject({ plf: 1500, ga: 25, alike: true });
    expect(cap(w)).toBeCloseTo(750, 9);
    expect(cap(w, { kind: "seismic" })).toBeCloseTo(1500 / 2.8, 9);
    // SPF takes each face to 0.92: 1380 / 2.
    expect(cap({ ...w, g: { value: 0.42, source: "test G" } })).toBeCloseTo(690, 9);
  });
  it("like faces with no Ga have no capacity, and it says what to state", () => {
    expect(wallCapacity(one({ otherFace: panels(600, null) }), { basis: "asd", kind: "wind", aspect: 1, sharesLine: false })).toEqual({ ok: false, why: expect.stringContaining("state ga for each face") });
  });
  it("blocked one side, unblocked the other: twice the weaker or the stronger alone", () => {
    const thin = (plf: number) => one({ studSpacingIn: 16, otherFace: panels(plf, 8, { blocked: false, nail: { size: "8d common", edgeIn: 6, fieldIn: 6 } }) });
    // Unblocked, studs at 16 in, field nails at 6 in: 0.8. 600 x 0.8 = 480, twice is 960: the 1000 alone governs.
    expect(cap(thin(600))).toBeCloseTo(500, 9);
    // 900 x 0.8 = 720, twice is 1440.
    expect(cap(thin(900))).toBeCloseTo(720, 9);
    // The wall is no more slender than its unblocked face may be.
    expect(wallCapacity(thin(900), { basis: "asd", kind: "wind", aspect: 2.5, sharesLine: false }).ok).toBe(false);
  });
  it("gypsum opposite panels adds in wind only", () => {
    const w = one({ otherFace: gypsum(200) });
    expect(cap(w)).toBeCloseTo(600, 9);
    expect(cap(w, { kind: "seismic" })).toBeCloseTo(1000 / 2.8, 9);
    // In E and F gypsum resists no seismic force; a strong gypsum face still can't govern there.
    const strong = one({ nominal: { plf: 300, source: src }, otherFace: gypsum(200) });
    expect(cap(strong, { kind: "seismic", sdc: "D" })).toBeCloseTo(400 / 2.8, 9);
    expect(cap(strong, { kind: "seismic", sdc: "E" })).toBeCloseTo(300 / 2.8, 9);
    // Past gypsum's 2:1 in seismic only the panels are counted, at 1.25 - 0.125 x 3.
    expect(cap(strong, { kind: "seismic", sdc: "D", aspect: 3 })).toBeCloseTo((300 * 0.875) / 2.8, 9);
  });
  it("unlike faces can't share a line by strength, and gypsum isn't counted in a wall taken whole", () => {
    const w = one({ otherFace: gypsum(200) });
    const at = { basis: "asd", kind: "wind", aspect: 1 } as const;
    expect(wallCapacity(w, { ...at, sharesLine: true })).toEqual({ ok: false, why: expect.stringContaining("4.3.5.5.1") });
    expect(wallCapacity(w, { ...at, sharesLine: false, whole: true }).ok).toBe(false);
    expect(wallCapacity(one({ otherFace: panels(600, 10) }), { ...at, sharesLine: true }).ok).toBe(true);
  });
  it("deflects on the two faces' stiffness together", () => {
    const stiff = { chord: { areaIn2: 16.5, ePsi: 1_600_000, source: src }, anchorSlip: { in: 0.1, source: src } };
    const at = { vPlf: 400, hFt: 8, bFt: 8 };
    const [single, both] = [wallDeflection(one(stiff), at), wallDeflection(one({ ...stiff, otherFace: panels(600, 10) }), at)];
    if (!single.ok || !both.ok) throw new Error("expected both");
    // v h / 1000 Ga: 400 x 8 / 15000 and / 25000.
    expect(single.shear).toBeCloseTo(0.21333, 4);
    expect(both.shear).toBeCloseTo(0.128, 6);
  });
  it("close nailing on both faces needs the joints apart (Table 4.3A footnote 6)", () => {
    const w = (jointsOffset?: boolean, edgeFramingIn = 2) => wallConditions(one({ nail: { size: "8d common", edgeIn: 4, fieldIn: 12 }, edgeFramingIn, otherFace: panels(600, 10, jointsOffset === undefined ? {} : { jointsOffset }) }), { heightFt: 9, sdc: "B" }).map((c) => c.code);
    expect(w()).toEqual(["face-joints-unstated"]);
    expect(w(false)).toEqual(["face-joints"]);
    expect(w(true)).toEqual([]);
    expect(w(false, 3)).toEqual([]);
  });
});

describe("washers at the foundation (4.3.6.4.3)", () => {
  const at = { aspect: 1, segmented: true };
  const plate = (o: object = {}): SdpwsAnchorBolts => ({ diameterIn: 0.625, source: "test", washer: { kind: "plate", thicknessIn: 0.229, widthIn: 3, lengthIn: 3, toEdgeIn: { first: 0.5 }, ...o } });
  const says = (b: SdpwsAnchorBolts, w = wall(), a = at) => anchorConditions(b, w, a).map((c) => c.message).join(" | ");
  it("a 3 x 3 x 0.229 in plate within 1/2 in of the sheathed edge passes", () => expect(says(plate())).toBe(""));
  it("a small, distant or badly slotted plate doesn't", () => {
    expect(says(plate({ thicknessIn: 0.1875 }))).toMatch(/under 0.229 x 3 x 3/);
    expect(says(plate({ toEdgeIn: { first: 0.75 } }))).toMatch(/over 1\/2 in/);
    // The edge matters only over 400 plf.
    expect(says(plate({ toEdgeIn: { first: 0.75 } }), wall({ nominal: { plf: 400, source: src } }))).toBe("");
    expect(says(plate({ slot: { widthIn: 13 / 16, lengthIn: 1.75, cutWasher: true } }))).toBe("");
    expect(says(plate({ slot: { widthIn: 0.875, lengthIn: 1.75, cutWasher: true } }))).toMatch(/slotted/);
  });
  it("asks for the other edge where that face is over 400 plf", () => {
    const both = wall({ ga: { kipsPerIn: 15, source: src }, otherFace: { kind: "wood_structural_panel", panel: "WSP", thicknessIn: 15 / 32, nail: { size: "8d common", edgeIn: 6, fieldIn: 12 }, blocked: true, nominal: { plf: 600, source: src }, ga: { kipsPerIn: 10, source: src } } });
    expect(tabulatedNominal(both)).toBeCloseTo(1500, 9);
    expect(says(plate(), both)).toMatch(/other sheathed edge/);
    expect(says(plate({ toEdgeIn: { first: 0.5, other: 0.5 } }), both)).toBe("");
  });
  it("cut washers only under every condition of the exception", () => {
    const cut = (o: object = {}): SdpwsAnchorBolts => ({ diameterIn: 0.625, source: "test", washer: { kind: "cut", shearOnly: true, upliftIgnoresDead: true, ...o } });
    expect(says(cut())).toBe("");
    expect(says(cut({ upliftIgnoresDead: false }))).toMatch(/dead load/);
    expect(says(cut(), wall(), { aspect: 2.5, segmented: false })).toMatch(/taken whole.*over 2:1/);
    expect(says(cut(), wall({ nominal: { plf: 1371, source: src } }))).toMatch(/over 1370/);
  });
});

describe("conditions of the assembly (4.3.5.3, 4.3.7.1, 4.2.8.1)", () => {
  const codes = (w: SdpwsWall, at: Partial<Parameters<typeof wallConditions>[1]> = {}) => wallConditions(w, { heightFt: 9, sdc: "B", ...at }).map((c) => `${c.severity}:${c.code}`);
  it("a complying wall has none", () => expect(codes(wall())).toEqual([]));
  it("nailing, studs and framing over the limits", () => {
    expect(codes(wall({ nail: { size: "8d common", edgeIn: 8, fieldIn: 12 } }))).toEqual(["error:edge-nailing"]);
    // 7/16 on studs at 24: 6 in along intermediate studs; thicker, or studs closer, 12.
    expect(codes(wall({ thicknessIn: 7 / 16, studSpacingIn: 24 }))).toEqual(["error:field-nailing"]);
    expect(codes(wall({ thicknessIn: 15 / 32, studSpacingIn: 24 }))).toEqual([]);
    expect(codes(wall({ edgeFramingIn: 2, nail: { size: "10d common", edgeIn: 3, fieldIn: 12 } }))).toEqual(["error:edge-framing"]);
    expect(codes(wall({ edgeFramingIn: 2, nail: { size: "8d common", edgeIn: 2, fieldIn: 12 } }))).toEqual(["error:edge-framing"]);
  });
  it("over 980 plf: the design category decides, and unstated is said", () => {
    const w = wall({ edgeFramingIn: 2 });
    expect(codes(w, { sdc: "D2" })).toEqual(["error:edge-framing"]);
    expect(codes(w, { sdc: "C" })).toEqual([]);
    expect(codes(w, { sdc: null })).toEqual(["warning:sdc-unstated"]);
  });
  it("unblocked: 6 in edge nailing and 16 ft high at most", () => {
    expect(codes(wall({ blocked: false }), { heightFt: 17 })).toEqual(["error:unblocked-nailing", "error:unblocked-height"]);
  });
  it("a diaphragm on framing at 48 in takes 6 in field nailing", () => {
    expect(diaphragmConditions(deck({ framingSpacingIn: 48 }), "x").map((c) => c.code)).toEqual(["field-nailing"]);
    expect(diaphragmConditions(deck(), "x")).toEqual([]);
  });
  it("close nailing at panel edges needs 3 in nominal framing (4.2.8.1.1(3))", () => {
    const close = (o: Partial<SdpwsDiaphragm>, edgeIn: number, size = "8d common") => diaphragmConditions(deck({ blocked: true, nail: { size, edgeIn, fieldIn: 12 }, ...o }), "x").map((c) => [c.code, c.severity]);
    expect(close({}, 2.5)).toEqual([["edge-framing-unstated", "warning"]]);
    expect(close({ edgeFramingIn: 2 }, 2.5)).toEqual([["edge-framing", "error"]]);
    expect(close({ edgeFramingIn: 3 }, 2.5)).toEqual([]);
    expect(close({}, 3)).toEqual([]);
    expect(close({ edgeFramingIn: 3 }, 3, "10d common")).toEqual([]);
    expect(close({}, 3, "10d common")).toEqual([["edge-framing-unstated", "warning"]]);
  });
  it("10d common at 3 in on 2 in framing only by the exception: edges not continuous, and vn for a 2 in face", () => {
    const tenD = (o: Partial<SdpwsDiaphragm>, faceIn?: 2 | 3) => diaphragmConditions(deck({ blocked: true, nail: { size: "10d common", edgeIn: 3, fieldIn: 12 }, edgeFramingIn: 2, nominal: { x: { plf: 1000, source: "test: Table 4.2A", ...(faceIn ? { faceIn } : {}) } }, ...o }), "x").map((c) => `${c.severity}:${c.code}`);
    // Unknown: each condition of the exception is asked for on its own.
    expect(tenD({})).toEqual(["warning:edge-continuity-unstated", "warning:nominal-face-unstated"]);
    expect(tenD({ continuousEdgeFramingIn: 3 })).toEqual(["warning:nominal-face-unstated"]);
    expect(tenD({}, 2)).toEqual(["warning:edge-continuity-unstated"]);
    // Permitted: 3 in at the continuous edges, or none continuous, with the 2 in values.
    expect(tenD({ continuousEdgeFramingIn: 3 }, 2)).toEqual([]);
    expect(tenD({ continuousEdgeFramingIn: 0 }, 2)).toEqual([]);
    // Prohibited: 2 in at a continuous edge; the 3 in values.
    expect(tenD({ continuousEdgeFramingIn: 2 }, 2)).toEqual(["error:edge-framing"]);
    expect(tenD({ continuousEdgeFramingIn: 3 }, 3)).toEqual(["error:nominal-face"]);
    // The exception is for 10d common at 3 in, never for closer nailing.
    expect(tenD({ nail: { size: "10d common", edgeIn: 2.5, fieldIn: 12 }, continuousEdgeFramingIn: 3 }, 2)).toEqual(["error:edge-framing"]);
    // The direction with the unread vn is the one held back.
    const both = deck({ blocked: true, nail: { size: "10d common", edgeIn: 3, fieldIn: 12 }, edgeFramingIn: 2, continuousEdgeFramingIn: 3, nominal: { x: { plf: 1000, source: "test", faceIn: 2 }, y: { plf: 1000, source: "test" } } });
    expect([diaphragmConditions(both, "x").length, diaphragmConditions(both, "y").length]).toEqual([0, 1]);
  });
});

describe("deflection", () => {
  const chord = { areaIn2: 16.5, ePsi: 1_600_000, source: "test: (2) 2x6" };
  it("Eq. 4.3-1 by hand: 0.0091 + 0.2308 + 0.1250 in", () => {
    const d = wallDeflection(wall({ ga: { kipsPerIn: 13, source: src }, chord, anchorSlip: { in: 0.125, source: "test" } }), { vPlf: 300, hFt: 10, bFt: 10 });
    if (!d.ok) throw new Error("not worked out");
    expect(d.bending).toBeCloseTo(0.00909, 5);
    expect(d.shear).toBeCloseTo(0.23077, 5);
    expect(d.slip).toBeCloseTo(0.125, 9);
    expect(d.total).toBeCloseTo(0.36486, 5);
  });
  it("Eq. 4.2-1 is for a rectangle square to the load, and any other plan is named", () => {
    const why = (pts: readonly (readonly [number, number])[], holes: readonly (readonly (readonly [number, number])[])[] = []) => {
      const at = (ps: readonly (readonly [number, number])[]) => ps.map(([x, y]) => ({ x: x * 304.8, y: y * 304.8 }));
      return notRectangular({ outline: at(pts), holes: holes.map(at) });
    };
    const turn = (deg: number) => [[0, 0], [40, 0], [40, 24], [0, 24]].map(([x, y]) => { const a = (deg * Math.PI) / 180; return [x! * Math.cos(a) - y! * Math.sin(a), x! * Math.sin(a) + y! * Math.cos(a)] as const; });
    expect(why([[0, 0], [40, 0], [40, 24], [0, 24]])).toBeNull();
    // The other way round, starting elsewhere, with a repeated corner and one along a side.
    expect(why([[40, 24], [40, 0], [40, 0], [18, 0], [0, 0], [0, 24]])).toBeNull();
    expect(why([[0, 0], [40, 0], [34, 24], [6, 24]])).toMatch(/trapezoid/);
    expect(why([[0, 0], [40, 0], [46, 24], [6, 24]])).toMatch(/skewed/);
    expect(why([[0, 0], [40, 0], [45, 26], [3, 20]])).toMatch(/four sides/);
    expect(why(turn(20))).toMatch(/turned from/);
    expect(why(turn(90))).toBeNull();
    expect(why([[0, 0], [40, 0], [40, 12], [30, 12], [30, 24], [0, 24]])).toMatch(/6 corners, not four/);
    expect(why([[0, 0], [40, 0], [20, 24]])).toMatch(/3 corners, not four/);
    expect(why([[0, 0], [40, 0], [40, 24], [0, 24]], [[[10, 8], [14, 8], [14, 12], [10, 12]]])).toMatch(/opening/);
    // Half an inch out over 24 ft is drafting; three inches is a shape.
    expect(why([[0, 0], [40, 0], [40 + 0.5 / 12, 24], [0, 24]])).toBeNull();
    expect(why([[0, 0], [40, 0], [40.25, 24], [0, 24]])).toMatch(/trapezoid/);
  });
  it("a missing input is named, never zero", () => {
    expect(wallDeflection(wall({ chord }), { vPlf: 300, hFt: 10, bFt: 10 })).toEqual({ ok: false, missing: ["ga", "anchorSlip"] });
    expect(diaphragmDeflection(deck(), { dir: "y", vPlf: 200, lFt: 40, wFt: 24 })).toMatchObject({ ok: false, missing: ["ga for load in y", "chord", expect.stringContaining("splices")] });
  });
  it("Eq. 4.2-1 by hand: 0.0126 + 0.3333 + 0.0150 in", () => {
    const d = diaphragmDeflection(deck({ chord, splices: [{ xFt: 12, slipIn: 0.03 }, { xFt: 12, slipIn: 0.03 }] }), { dir: "x", vPlf: 200, lFt: 40, wFt: 24 });
    if (!d.ok) throw new Error("not worked out");
    expect(d.bending).toBeCloseTo(0.01263, 5);
    expect(d.shear).toBeCloseTo(0.33333, 5);
    expect(d.slip).toBeCloseTo(0.015, 9);
  });
  it("diaphragm capacity by load direction: 670 / 2.0 in x, refused in y", () => {
    expect(diaphragmCapacity(deck(), { basis: "asd", kind: "wind", dir: "x" })).toMatchObject({ ok: true, plf: 335 });
    expect(diaphragmCapacity(deck(), { basis: "asd", kind: "wind", dir: "y" }).ok).toBe(false);
  });
});
