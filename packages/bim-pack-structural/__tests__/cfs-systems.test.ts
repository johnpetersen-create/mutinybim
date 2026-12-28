// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The steel calculations past one simple member: built-up members, headers,
 * track, uplift, shear walls, tall strap walls, torsion and cold work.
 *
 * Numbers marked "apart" were worked out outside this code: hand arithmetic
 * from the clause, section properties from a finite-element mesh
 * (sectionproperties 3) and frames from PyNiteFEA.
 */
import {
  cfsGross, cfsBuiltUpColumnSchema, cfsHeaderSchema, cfsMemberSchema, cfsPrescriptiveSchema, cfsShearWallSchema, cfsSpansSchema, cfsStrapWallSchema, cfsTrackSchema, cfsUpliftSchema, checkBuiltUpColumn, checkCfsHeader, checkCfsMember, checkCfsPrescriptive, checkCfsShearWall, checkCfsSpans,
  checkCfsStrapWall, checkCfsTrack, checkCfsUplift, coldWorkYield, cfsOpeningFactor, parseCfsDesignation, twistFactor, type CfsCheck,
} from "@permitzip/bim-pack-structural";

const steel = { fyKsi: 50, fuKsi: 65, materialSource: "Synthetic", method: "ASD" as const, combination: "Synthetic", loadSource: "Synthetic" };
const S = "Synthetic";
type Made<T> = T extends { readonly refused: string } ? never : T;
const got = <T extends object>(r: T): Made<T> => { if ("refused" in r) throw new Error(String(r.refused)); return r as Made<T>; };
const refusal = (r: unknown): string => (r && typeof r === "object" && "refused" in r ? String(r.refused) : "not refused");
const at = (r: { readonly checks: readonly CfsCheck[] }, key: string): CfsCheck => { const c = r.checks.find((x) => x.key === key); if (!c) throw new Error(`no ${key} in ${r.checks.map((x) => x.key).join(", ")}`); return c; };
const shape = (d: string) => { const p = parseCfsDesignation(d); if (!p.ok) throw new Error(p.reason); return p.shape; };
const near = (v: number | null | undefined, want: number, share = 0.005) => expect(Math.abs((v ?? NaN) / want - 1)).toBeLessThan(share);

describe("two studs as one column, S100 I1.2", () => {
  const pair = (more: object = {}) => got(checkBuiltUpColumn(cfsBuiltUpColumnSchema.parse({
    ...steel, designation: "600S162-54", heightFt: 9, lyIn: 108, ltIn: 108, bracingSource: S, axialLb: 4000, uniformPlf: 40, ends: { kind: "seated", gapIn: 0.0625, source: S }, fasteners: { spacingIn: 12, availableLb: 900, source: S }, ...more,
  })));
  it("matches the strength worked out apart, with the fasteners' slenderness counted", () => {
    const r = pair();
    expect(r.acts).toBe("together");
    near(r.slendernessTogether, 154.86);
    near(at(r, "compression").capacity, 5720);
    expect(at(r, "bending").demand).toBeCloseTo(405, 6);
    expect(r.passes).toBe(true);
  });
  it("counts as two studs side by side when any one condition is missed, and says which", () => {
    const apart = [
      pair({ fasteners: { spacingIn: 60, availableLb: 900, source: S } }), pair({ fasteners: { spacingIn: 12, availableLb: 100, source: S } }), pair({ ends: { kind: "none" } }),
      pair({ ends: { kind: "seated", gapIn: 0.25, source: S } }), pair({ ends: { kind: "fastened", diameterIn: 0.19, spacingIn: 2, lengthIn: 9 } }), pair({ ends: { kind: "welded", lengthIn: 5 } }),
    ];
    expect(apart.map((r) => r.acts)).toEqual(Array(6).fill("apart"));
    expect(apart.map((r) => /I1\.2\(([abc])\)/.exec(r.why.join())?.[1] ?? "seat")).toEqual(["a", "c", "b", "seat", "b", "b"]);
    const one = got(checkCfsMember(cfsMemberSchema.parse({ ...steel, designation: "600S162-54", lengthFt: 9, lyIn: 108, ltIn: 108, bracingSource: S, axialLb: 1000, uniformPlf: 0 })));
    for (const r of apart) near(at(r, "compression").capacity, 2 * (at(one, "compression").capacity ?? 0), 1e-9);
    expect(pair().checks[0]!.capacity! / apart[0]!.checks[0]!.capacity!).toBeGreaterThan(1.3);
  });
  it("fails over its strength and refuses what it can't pair", () => {
    expect(pair({ axialLb: 9000 }).passes).toBe(false);
    near(at(pair({ axialLb: 9000 }), "axial_bending").ratio, 1.775);
    expect(refusal(checkBuiltUpColumn(cfsBuiltUpColumnSchema.parse({ ...steel, designation: "600T125-54", heightFt: 9, lyIn: 1, ltIn: 1, bracingSource: S, axialLb: 1, ends: { kind: "none" }, fasteners: { spacingIn: 12, availableLb: 1, source: S } })))).toMatch(/no lips/);
  });
});

describe("headers, S240-15 B3.3", () => {
  const header = (more: object = {}) => got(checkCfsHeader(cfsHeaderSchema.parse({
    ...steel, designation: "1000S162-54", assembly: "box", detail: S, spanFt: 6.25, uniformPlf: 450, bearingIn: 3, concentrated: { loadLb: 600, lengthIn: 1.625 }, topTrack: { thicknessIn: 0.0566, flangeIn: 1.25, flanges: "down_over_header" }, service: { uniformPlf: 300, spanOver: 360, source: S }, ...more,
  })));
  it("matches bending and web crippling worked out apart", () => {
    const r = header();
    expect(at(r, "bending").demand).toBeCloseTo((450 * 6.25 ** 2) / 8, 6);
    near(at(r, "bending").capacity, 7844.6);
    near(at(r, "end").capacity, 1588.5);
    near(at(r, "concentrated").capacity, 3553.7);
    expect(r.passes).toBe(true);
  });
  it("credits the track over a box only where its flanges lap the webs", () => {
    const [down, up] = [header(), header({ topTrack: { thicknessIn: 0.0566, flangeIn: 1.25, flanges: "up" } })];
    // Alpha 1.406, and 1.80 in place of 1.65.
    near(at(down, "concentrated").capacity! / at(up, "concentrated").capacity!, (1.406 * 1.65) / 1.8, 0.001);
  });
  it("asks for the fasteners of a back-to-back pair, limits them to a sixth of the span, and stays open without them", () => {
    const b = (fasteners?: object) => header({ assembly: "back_to_back", topTrack: undefined, ...(fasteners ? { fasteners } : {}) });
    expect(b().complete).toBe(false);
    expect(at(b({ spacingIn: 12, gaugeIn: 8, tensionLb: 500, source: S }), "fasteners").capacity).toBeCloseTo(75 / 6, 6);
    expect(at(b({ spacingIn: 13, gaugeIn: 8, tensionLb: 500, source: S }), "fasteners").status).toBe("over");
    expect(at(b({ spacingIn: 12, gaugeIn: 8, tensionLb: 50, source: S }), "fasteners").status).toBe("over");
  });
});

describe("track between its supports", () => {
  const track = (more: object) => got(checkCfsTrack(cfsTrackSchema.parse({ ...steel, designation: "600T125-54", use: "between_studs", spanIn: 16, points: [{ atIn: 5, loadLb: 250 }], ...more })));
  it("matches the moment and shear by hand, and bending within the finite-element section's", () => {
    const r = track({ spans: 1 });
    expect(r.momentsLbFt.underLoad).toBeCloseTo((250 * 5 * 11) / 16 / 12, 6);
    near(at(r, "shear").capacity, 1882.2);
    // 128.7 lb-ft if no part of the web buckled: the tips yield first. The web loses a little.
    expect(at(r, "under_load").capacity).toBeLessThan(128.8);
    expect(at(r, "under_load").capacity).toBeGreaterThan(124);
    expect(at(track({ spans: 1, points: [{ atIn: 5, loadLb: 500 }] }), "under_load").status).toBe("over");
  });
  it("bends nothing for a load within 3/4 in of a stud, and something just past it", () => {
    expect(track({ points: [{ atIn: 0.75, loadLb: 5000 }] })).toMatchObject({ inLine: true, passes: true, reactionLb: 5000 });
    expect(track({ points: [{ atIn: 0.76, loadLb: 250 }] }).inLine).toBe(false);
    expect(track({ points: [{ atIn: 15.25, loadLb: 5000 }] }).inLine).toBe(true);
  });
  it("puts less moment under the load and some over a stud when the track runs on", () => {
    const [one, three] = [track({ spans: 1 }), track({ spans: 3 })];
    expect(three.momentsLbFt.underLoad).toBeLessThan(one.momentsLbFt.underLoad);
    expect(three.momentsLbFt.overSupport).toBeGreaterThan(0);
  });
  it("is open across an opening until its bracing, ends and movement are stated", () => {
    const head = { use: "across_opening", spanIn: 48, points: [], uniformPlf: 60 };
    expect(track(head).checks.filter((c) => c.status === "not_checked").map((c) => c.key)).toEqual(["bending", "ends", "deflection"]);
    expect(track({ ...head, bracedIn: "held", bracingSource: S, end: { availableLb: 300, source: S }, service: { uniformPlf: 40, spanOver: 240, source: S } }).passes).toBe(true);
    expect(at(track({ ...head, bracedIn: "held", end: { availableLb: 100, source: S } }), "ends").status).toBe("over");
  });
  it("refuses a stud, no load, or a load off the end", () => {
    const valid = { ...steel, designation: "600T125-54", use: "between_studs", spanIn: 16, points: [{ atIn: 5, loadLb: 1 }] };
    for (const [more, why] of [
      [{ designation: "600S162-54" }, /not a track/],
      [{ points: [] }, /no load/],
      [{ points: [{ atIn: 20, loadLb: 1 }] }, /past the end/],
    ] as const) {
      expect(refusal(checkCfsTrack(cfsTrackSchema.parse({ ...valid, ...more })))).toMatch(why);
    }
  });
});

describe("uplift down a stud", () => {
  const steelOf = (designation: string) => ({ designation, fyKsi: 50, fuKsi: 65 });
  const uplift = (upliftLb: number, base: object = { kind: "track", anchorSpacingIn: 32, studSpacingIn: 16, offAnchorIn: 4, anchorLb: 1500, source: S }, screws: object = {}) => got(checkCfsUplift(cfsUpliftSchema.parse({
    method: "ASD", combination: S, loadSource: S, materialSource: S, upliftLb, stud: steelOf("600S162-54"), track: steelOf("600T125-54"), screws: { size: "No. 10", diameterIn: 0.19, nominalShearLb: 1400, count: 2, source: S, edgeIn: 0.6, ...screws }, base,
  })));
  it("matches each link worked out by hand", () => {
    const r = uplift(150);
    near(at(r, "tear").capacity, (0.6 * 2 * 2 * 0.0566 * 65 * (0.6 - 0.095) * 1000) / 3);
    near(at(r, "rupture").capacity, (2 * (1.625 - 0.19) * 0.0566 * 65 * 1000) / 3);
    // Two studs stand on one 32 in length, 4 in and 20 in along it: R = 150 (28 + 12) / 32, and the most is at the second.
    expect(at(r, "track_under_load").demand).toBeCloseTo(((150 * 40) / 32) * 20 / 12 - (150 * 16) / 12, 6);
    expect(r.passes).toBe(true);
  });
  it("fails the link that fails, and a hold-down leaves the track out of it", () => {
    expect(uplift(220).checks.filter((c) => c.status === "over").map((c) => c.key)).toEqual(["track_under_load", "track_bending_shear"]);
    const held = uplift(220, { kind: "hold_down", availableLb: 300, source: S });
    expect(held.passes).toBe(true);
    expect(held.checks.some((c) => c.key.startsWith("track_"))).toBe(false);
    expect(uplift(320, { kind: "hold_down", availableLb: 300, source: S }).passes).toBe(false);
    expect(uplift(150, undefined, { edgeIn: 0.25 }).passes).toBe(false);
  });
});

describe("sheathed shear walls", () => {
  const wall = (more: Record<string, unknown> = {}, sheathing: object = {}) => cfsShearWallSchema.parse({
    basis: "seismic", method: "LRFD", heightFt: 9, lengthFt: 4, shearLb: 1500, combination: S, loadSource: S,
    sheathing: { material: "wood", nominalPlf: 900, table: { document: S, table: S, row: S, maxAspect: 4, minMils: 33 }, blocked: true, edgeScrewIn: 4, detail: S, stiffness: { thicknessIn: 0.4375, panel: "osb", gKsi: 200, source: S }, ...sheathing }, framing: { stud: "600S162-54", track: "600T125-54", fyKsi: 50, spacingIn: 16 },
    chord: { designation: "600S162-54", count: 2, fyKsi: 50, fuKsi: 65, materialSource: S, gravityLb: 800, leastGravityLb: 300, lyIn: 48, ltIn: 48, bracingSource: S, end: { kind: "connector", source: S } }, holdDown: { availableLb: 13_000, stretchIn: 0.1, source: S }, shearAnchorage: { availableLb: 6000, source: S },
    collector: { share: 1, availableLb: 6000, source: S }, drift: { amplify: 4, limitIn: 2.7, source: S }, ...more,
  });
  it("carries the story above down: 900 lb a chord there, onto this wall's own", () => {
    const [alone, under] = [{}, { above: { overturningLb: 900, source: S } }].map((x) => got(checkCfsShearWall(wall(x))));
    if (!alone || !under) throw new Error("walls");
    expect(alone.overturningLb).toBeCloseTo((5760 * 9) / 4, 6);
    expect(under.overturningLb - alone.overturningLb).toBeCloseTo(900, 9);
    expect(under.chordCompressionLb - alone.chordCompressionLb).toBeCloseTo(900, 9);
    expect(under.upliftLb - alone.upliftLb).toBeCloseTo(900, 9);
    // The chords as a beam's flanges, 0.556 in2 a stud, two studs, 48 in apart: 0.9 x 108^2 / (29,500 x 1.11 x 48).
    expect(under.deflectionIn! - alone.deflectionIn!).toBeCloseTo((0.9 * 108 ** 2) / (29_500 * 2 * cfsGross(shape("600S162-54")).areaIn2 * 48), 9);
    expect(alone.external.join(" ")).toMatch(/The other stories/);
  });
  it("matches a Type I wall worked out by hand, with everything else holding its expected strength", () => {
    const r = got(checkCfsShearWall(wall()));
    // 9 ft over 4 ft is past 2 to 1: 900 x 4 x (2 x 4 / 9).
    expect(r.nominalLb).toBeCloseTo(3200, 6);
    expect(at(r, "wall_shear").capacity).toBeCloseTo(0.6 * 3200, 6);
    expect(r.expectedLb).toBeCloseTo(1.8 * 3200, 6);
    expect(r.chordCompressionLb).toBeCloseTo((5760 * 9) / 4 + 800, 6);
    expect(r.upliftLb).toBeCloseTo((5760 * 9) / 4 - 300, 6);
    near(r.deflectionIn, 0.38268, 0.001);
    expect(got(checkCfsShearWall(wall({ overstrength: { factor: 3, source: S } }))).designShearLb).toBe(4500);
  });
  it("works a Type II factor from the openings and never raises a wall with none", () => {
    // r = 1 / (1 + 6 x 10 / (8 x 10)); F = r / (3 - 2r); Ca = F / 0.5.
    expect(cfsOpeningFactor(0.5, 0.75)).toBeCloseTo(0.61538, 5);
    expect(cfsOpeningFactor(1, 0.5)).toBe(1);
    const two = { basis: "other", method: "ASD", type: "II", heightFt: 8, lengthFt: 20, segmentsFt: [3, 7], openingHeightFt: 6, shearLb: 2400 };
    const r = got(checkCfsShearWall(wall(two)));
    near(at(r, "wall_shear").capacity, 0.61538 * 900 * (3 * 0.75 + 7) / 2);
    near(r.upliftLb, (2400 * 8) / (0.61538 * 10) - 300);
    expect(at(r, "drift").status).toBe("unsupported");
    expect(r.complete).toBe(false);
  });
  it("checks the row's own limits, at them and past them", () => {
    const status = (key: string, more: Record<string, unknown>, sheathing: object = {}) => at(got(checkCfsShearWall(wall(more, sheathing))), key).status;
    expect([status("aspect", { lengthFt: 2.25 }), status("aspect", { lengthFt: 2.2 })]).toEqual(["ok", "over"]);
    expect([status("length", { lengthFt: 2, heightFt: 8 }), status("length", { lengthFt: 1.9, heightFt: 7 })]).toEqual(["ok", "over"]);
    expect(status("framing_mils", {}, { table: { document: S, table: S, row: S, maxAspect: 4, minMils: 68 } })).toBe("over");
    expect(status("track_flange", {})).toBe("ok");
    expect(status("wall_shear", { shearLb: 1921 })).toBe("over");
  });
  it("refuses or leaves open what the standards don't give", () => {
    expect(refusal(checkCfsShearWall(wall({ method: "ASD" })))).toMatch(/strength level/);
    expect(refusal(checkCfsShearWall(wall({}, { blocked: false })))).toMatch(/unblocked/);
    expect(refusal(checkCfsShearWall(wall({ type: "II", segmentsFt: [2, 2], openingHeightFt: 4 }, { material: "gypsum" })))).toMatch(/Type II/);
    expect(at(got(checkCfsShearWall(wall({ lengthFt: 6 }, { material: "gypsum" }))), "drift").status).toBe("unsupported");
    // A movement from a test stands in where the standards have no equation: as stated, for that wall, up to that shear.
    const measured = { deflectionIn: 0.3, shearLb: 1600, heightFt: 9, lengthFt: 6, withHoldDown: true, source: "Synthetic test report" };
    const gypsum = (more: object, wallMore: object = {}) => at(got(checkCfsShearWall(wall({ lengthFt: 6, measured: { ...measured, ...more }, ...wallMore }, { material: "gypsum" }))), "drift");
    expect(gypsum({})).toMatchObject({ status: "ok", clause: "-" });
    expect(gypsum({}).demand).toBeCloseTo(0.3 * 4, 9);
    expect(gypsum({}).how).toMatch(/not worked out: Synthetic test report/);
    // Its hold-down left out of the test: 9 ft over 6 ft times 0.1 in more. Half the shear moves it no less.
    expect(gypsum({ withHoldDown: false }).demand).toBeCloseTo((0.3 + 0.15) * 4, 9);
    expect(gypsum({}, { shearLb: 800 }).demand).toBeCloseTo(0.3 * 4, 9);
    expect(gypsum({ deflectionIn: 0.7 }).status).toBe("over");
    for (const off of [{ shearLb: 1400 }, { heightFt: 8 }, { lengthFt: 4 }]) expect(gypsum(off)).toMatchObject({ status: "not_checked", demand: null });
    // Where the standard has an equation, the equation stands.
    expect(at(got(checkCfsShearWall(wall({ measured: { ...measured, lengthFt: 4, deflectionIn: 9 } }))), "drift").clause).toBe("S400-15 E1.4.1.4");
    expect(gypsum({}, { above: { overturningLb: 900, source: S } }).status).toBe("not_checked");
    const bare = got(checkCfsShearWall(wall({ holdDown: undefined, shearAnchorage: undefined, collector: undefined })));
    expect(bare.checks.filter((c) => c.status === "not_checked").map((c) => c.key)).toEqual(expect.arrayContaining(["hold_down", "shear_anchorage", "collector"]));
    expect(bare.complete).toBe(false);
  });
});

describe("a strap wall too tall for a truss", () => {
  const wall = (lengthFt: number, more: object = {}) => cfsStrapWallSchema.parse({
    basis: "other", method: "LRFD", heightFt: 10, lengthFt, shearLb: 1000, combination: S, loadSource: S, strap: { widthIn: 3, thicknessIn: 0.0451, fyKsi: 33, fuKsi: 45, faces: 2, source: S }, strapEnd: { kind: "welded", availableLb: 12_000, source: S },
    chord: { designation: "600S162-97", count: 2, fyKsi: 50, fuKsi: 65, materialSource: S, gravityLb: 500, leastGravityLb: 200, lyIn: 60, ltIn: 60, bracingSource: S, end: { kind: "connector", source: S } }, holdDown: { availableLb: 9000, stretchIn: 0.1, source: S }, shearAnchorage: { availableLb: 5000, source: S }, drift: { amplify: 1, limitIn: 0.6, source: S }, ...more,
  });
  const frame = { topInertiaIn4: 0.0587, topAreaIn2: 0.48, holdDownHeightIn: 12, source: S };
  it("needs the frame past the limit, and not at it", () => {
    expect(refusal(checkCfsStrapWall(wall(5)))).toBe("not refused");
    expect(refusal(checkCfsStrapWall(wall(4.9)))).toMatch(/frame/);
    expect(got(checkCfsStrapWall(wall(5))).frame).toBeNull();
  });
  it("bends the chords as a frame analysis does, and more in a narrower wall", () => {
    const [four, three] = [got(checkCfsStrapWall(wall(4, { frame }))), got(checkCfsStrapWall(wall(3, { frame })))];
    expect(four.frame).not.toBeNull();
    // The base moment stands to the frame's shear as in the PyNiteFEA run of this same frame: 210.98 lb-ft for 55.01 lb.
    near(four.frame!.baseMomentLbFt / four.frame!.shearLb, 210.98 / 55.01, 0.002);
    near(four.frame!.chordMomentLbFt / four.frame!.baseMomentLbFt, 183.33 / 210.98, 0.002);
    expect(three.frame!.shearLb).toBeGreaterThan(four.frame!.shearLb);
    expect(four.checks.some((c) => c.key === "chord_biaxial" || /both ways/i.test(c.label))).toBe(true);
  });
});

describe("torsion, weak axis and cold work in one member", () => {
  const stud = (more: object) => got(checkCfsMember(cfsMemberSchema.parse({ ...steel, designation: "600S162-54", lengthFt: 9, lyIn: 54, ltIn: 54, bracingSource: S, axialLb: 0, uniformPlf: 36, ...more })));
  it("matches bimoment and warping stress from a finite-element mesh", () => {
    const [toLips, away] = [0.5, -0.5 - 2 * cfsGross(shape("600S162-54")).mIn].map((offsetIn) => twistFactor(shape("600S162-54"), { momentKipIn: 2, perIn: 0.003, offsetIn, lengthIn: 54 }));
    near(toLips!.bimoment, 1.2007, 0.01);
    // 0.5364 at the web's corner, raised 15% there by H4.
    expect(toLips!.atWebCorner).toBe(true);
    near(toLips!.factor, 0.5364 * 1.15, 0.01);
    expect(away!.atWebCorner).toBe(false);
    // The same twist the other way: worst at the lip's end, 0.3897 in the mesh, which reaches the steel's outer edge.
    near(away!.bimoment, toLips!.bimoment, 1e-9);
    near(away!.factor, 0.3897, 0.05);
  });
  it("has no twist for a load through the shear center, and leaves twist with other loads unsupported", () => {
    near(twistFactor(shape("600S162-54"), { momentKipIn: 2, perIn: 0.003, offsetIn: 0, lengthIn: 1 }).factor, 1, 0.01);
    for (const more of [{ axialLb: 500 }, { weakAxis: { uniformPlf: 4, spanIn: 54, compresses: "web", source: S } }]) expect(at(stud({ ...more, twist: { offsetIn: 0.5, source: S } }), "twist").status).toBe("unsupported");
  });
  it("adds weak-axis bending to the rest, and changes nothing when it isn't there", () => {
    const [plain, both] = [stud({ axialLb: 800 }), stud({ axialLb: 800, weakAxis: { uniformPlf: 5, spanIn: 54, compresses: "lips", source: S } })];
    expect(both.worst!).toBeGreaterThan(plain.worst!);
    for (const key of ["bending", "compression", "shear"]) expect(at(both, key)).toEqual(at(plain, key));
  });
  it("adds cold-work strength only to a section local buckling leaves whole", () => {
    const heavy = coldWorkYield(shape("362S162-97"), { fyKsi: 33, fuKsi: 45 }, "compression");
    if ("refused" in heavy) throw new Error(heavy.refused);
    near(heavy.cornerFyKsi, 52.439, 0.001);
    near(heavy.fyaKsi, 36.489, 0.001);
    expect(refusal(coldWorkYield(shape("600S162-54"), { fyKsi: 50, fuKsi: 65 }, "compression"))).toMatch(/local buckling/);
    expect(refusal(coldWorkYield(shape("362S162-97"), { fyKsi: 50, fuKsi: 55 }, "compression"))).toMatch(/1\.2/);
  });
  it("braces a stud with its board, and checks it without", () => {
    const board = { fastenerSpacingIn: 12, maxAxialLb: 5000, source: S };
    const r = stud({ lyIn: 108, ltIn: 108, axialLb: 1500, sheathing: { ...board, bare: { axialLb: 1200, uniformPlf: 5, source: S } } });
    expect(r.checks.filter((c) => c.key.startsWith("bare_")).length).toBeGreaterThan(1);
    expect(at(r, "compression").capacity!).toBeGreaterThan(at(stud({ lyIn: 108, ltIn: 108, axialLb: 1500 }), "compression").capacity!);
    expect(at(stud({ axialLb: 5001, sheathing: { ...board, bare: { axialLb: 1, uniformPlf: 1, source: S } } }), "sheathing_fasteners").status).toBe("over");
  });
});

describe("several spans", () => {
  const joist = (more: object = {}) => got(checkCfsSpans(cfsSpansSchema.parse({ ...steel, designation: "1000S162-54", spansFt: [12, 12], bearingIn: 3.5, steadyPlf: 40, braces: { topIn: "held", bottomIn: "held", source: S }, ...more })));
  it("matches two equal spans in closed form", () => {
    const r = joist();
    near(r.momentsLbFt.hogging, (40 * 144) / 8, 1e-6);
    near(r.momentsLbFt.sagging, (9 * 40 * 144) / 128, 1e-3);
    expect(r.reactions.map((x) => Math.round(x.mostLb))).toEqual([180, 600, 180]);
  });
  it("loads the spans that hurt, and finds uplift past a cantilever", () => {
    const r = joist({ patternPlf: 40 });
    expect(r.patterns).toBe(4);
    expect(r.momentsLbFt.sagging).toBeGreaterThan(joist({ steadyPlf: 80 }).momentsLbFt.sagging);
    const over = joist({ spansFt: [6], rightOverhangFt: 6, steadyPlf: 40, points: [{ atFt: 12, loadLb: 100 }] });
    // 40 x 12 x 0 about the middle of the 12 ft, so only the end load lifts the far support.
    expect(over.reactions[0]!.leastLb).toBeCloseTo(-100, 4);
    expect(over.complete).toBe(false);
  });
});

describe("the prescriptive standard, S230-19", () => {
  const house = { scope: ["walls", "floors"], stories: 2, storyHeightFt: 9, studLengthFt: 9, meanRoofHeightFt: 24, wind: { mph: 115, exposure: "B" }, groundSnowPsf: 25, seismicCategory: "B", floorDeadPsf: 10, floorLivePsf: 40, roofDeadPsf: 12, wallDeadPsf: 10, roofSlopePer12: 6 };
  const allowed = [{ designation: "1000S162-54", spanFt: 17 }, { designation: "800S162-54", spanFt: 13 }, { designation: "1000S162-43", spanFt: 14.5 }];
  const joists = (more: object = {}) => ({ member: "Joists", use: "floor_joist", table: S, row: S, spanFt: 14, allowed, bearing: { lengthIn: 1.5, interior: false }, ...more });
  const run = (more: object = {}) => checkCfsPrescriptive(cfsPrescriptiveSchema.parse({ ...house, ...more }));
  it("picks the lightest section the engineer's reading allows, and none where none reaches", () => {
    expect(run({ spans: [joists()] }).picks[0]).toMatchObject({ lightest: "1000S162-43" });
    expect(run({ spans: [joists({ spanFt: 18 })] }).picks[0]?.lightest).toBeNull();
    expect(run({ spans: [joists({ provided: { designation: "800S162-54", fyKsi: 50 } })] }).rows.some((r) => r.status === "outside" && /Joists/.test(r.item))).toBe(true);
  });
  it("names what is missing and never settles without it", () => {
    const r = run();
    expect(r.verdict).toBe("not settled");
    expect(r.missing.length).toBeGreaterThan(5);
    expect(run({ stories: 4 }).verdict).toBe("engineered design");
  });
});
