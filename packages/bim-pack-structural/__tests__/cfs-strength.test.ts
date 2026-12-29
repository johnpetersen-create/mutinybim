/**
 * @jest-environment node
 *
 * Cold-formed steel sections and strength, against published values. Section
 * properties, moments and shears are compared with the trade's published tables
 * (SFIA and SSMA product guides) for a handful of sections; the axial and
 * interaction numbers with hand arithmetic from the clauses.
 */
import { cfsGenericSections, cfsPrescriptiveSchema, cfsStrapWallSchema, checkCfsPrescriptive, checkCfsStrapWall, screwTension, studEndInTrack, checkCfsMember, checkCfsScrews, cfsGross, cfsMemberSchema, cfsScrewSchema, cfsSelectSchema, parseCfsDesignation, selectCfsSection, strongAxisBending, studInTrack, webCrippling, webShear, axialCompression, canRoll, type CfsMemberInput, type CfsShape, type CfsStrapWallInput } from "../src";

const shape = (d: string): CfsShape => { const p = parseCfsDesignation(d); if (!p.ok) throw new Error(p.reason); return p.shape; };
const G50 = { fyKsi: 50, fuKsi: 65 };
const G33 = { fyKsi: 33, fuKsi: 45 };
const nominal = (r: ReturnType<typeof webShear>): number => { if (!r.ok) throw new Error(r.reason); return r.nominal; };

describe("designations", () => {
  it("reads studs and track, and says which dimensions are only customary", () => {
    expect(shape("600S162-54")).toMatchObject({ kind: "stud", depthIn: 6, flangeIn: 1.625, lipIn: 0.5, thicknessIn: 0.0566, basis: { lip: "convention" } });
    expect(shape("362S162-33").depthIn).toBe(3.625);
    expect(shape("600T125-54")).toMatchObject({ kind: "track", lipIn: 0 });
  });
  it.each(["6S162-54", "600S162", "600S162-55", "0600S162-054", "600X162-54", "W6x9", ""])("refuses %p", (d) => expect(parseCfsDesignation(d).ok).toBe(false));
  it("asks for a lip no convention gives, and records that it was entered", () => {
    expect(parseCfsDesignation("600S175-54").ok).toBe(false);
    const p = parseCfsDesignation("600S175-54", { lipIn: 0.5 });
    expect(p.ok && p.shape.basis.lip).toBe("entered");
  });
});

describe("gross properties", () => {
  it.each([
    ["600S162-54", { areaIn2: 0.556, ixIn4: 2.86, sxIn3: 0.953, rxIn: 2.267, iyIn4: 0.18, ryIn: 0.57, roIn: 2.562, beta: 0.832, cwIn6: 1.337 }],
    ["600S162-33", { areaIn2: 0.344, ixIn4: 1.793, roIn: 2.587, beta: 0.828, cwIn6: 0.861 }],
    ["800S162-54", { areaIn2: 0.67, ixIn4: 5.736, roIn: 3.113 }],
    ["600T125-54", { areaIn2: 0.48, ixIn4: 2.345, sxIn3: 0.757 }],
  ])("%s matches the published table", (d, want) => {
    const g = cfsGross(shape(d)) as unknown as Record<string, number>;
    for (const [k, v] of Object.entries(want)) expect(Math.abs(g[k]! / v - 1)).toBeLessThan(0.006);
  });
});

describe("strength", () => {
  // Allowable moment, kip-in: local buckling with the flange held (published Ma) and distortional with no rotational restraint (published Mad).
  it.each([
    ["800S162-54", G50, 36.79, 32.81], ["1000S162-54", G50, 47.07, null], ["800S162-43", G33, 20.14, 18.33], ["600S162-33", G33, 11.41, 9.47],
  ] as const)("%s bending", (d, m, local, distortional) => {
    const at = { lyIn: 1, ltIn: 1 };
    expect(nominal(strongAxisBending(shape(d), m, at, { braced: true, kPhi: 1e6 })) / 1.67).toBeCloseTo(local, 1);
    if (distortional) expect(nominal(strongAxisBending(shape(d), m, at, { braced: true })) / 1.67).toBeCloseTo(distortional, 1);
  });
  it("shear, and shear beside a punchout", () => {
    expect(nominal(webShear(shape("600S162-54"), G50)) / 1.6).toBeCloseTo(2.822, 2);
    expect(nominal(webShear(shape("800S162-54"), G50)) / 1.6).toBeCloseTo(2.091, 2);
    const hole = { depthIn: 1.5, lengthIn: 4.5, spacingIn: 24, endClearIn: 10 };
    expect(nominal(webShear(shape("600S162-54"), G50, hole)) / 1.6).toBeCloseTo(1.947, 2);
  });
  it("compression with bracing at 48 in", () => {
    // Fcre = 39.86 ksi, Fn = 0.658^(50/39.86) x 50 = 29.58 ksi, Ae = 0.3999 sq in.
    expect(nominal(axialCompression(shape("600S162-54"), G50, { lxIn: 144, lyIn: 48, ltIn: 48 }))).toBeCloseTo(11.83, 1);
  });
  it("web crippling of an end bearing on one flange matches the published table", () => {
    const at = (c: Parameters<typeof webCrippling>[3]) => { const r = webCrippling(shape("350S162-54"), G50, 1, c); if (!r.ok) throw new Error(r.reason); return (r.nominal / r.safety) * 1000; };
    expect(at("end-one-flange")).toBeCloseTo(637, -1);
  });
  it("a stud end in track is weaker beside an opening, and weakest with its web to it", () => {
    const track = { thicknessIn: 0.0566, fuKsi: 65 };
    const [a, b, c] = (["interior", "opening_lips", "opening_web"] as const).map((p) => nominal(studInTrack(shape("600S162-54"), G50, track, p)));
    expect(b! / a!).toBeCloseTo(2.78 / 3.7, 3);
    expect(c! / a!).toBeCloseTo(1.85 / 3.7, 3);
    expect(studInTrack(shape("600S162-54"), G50, { thicknessIn: 0.0451, fuKsi: 65 }, "opening_web").ok).toBe(false);
  });
});

const member = (o: Partial<CfsMemberInput> = {}) => cfsMemberSchema.parse({
  designation: "600S162-54", ...G50, materialSource: "test", method: "ASD", lengthFt: 12, lyIn: 48, ltIn: 48, bracingSource: "test",
  axialLb: 1000, uniformPlf: 24, combination: "D + 0.6W", loadSource: "test", service: { uniformPlf: 16.8, spanOver: 240, source: "test" }, end: { kind: "track", thicknessIn: 0.0566, fuKsi: 65, seat: { gapIn: 0.125, source: "test" } }, ...o,
});
const check = (o: Partial<CfsMemberInput> = {}) => { const r = checkCfsMember(member(o)); if ("refused" in r) throw new Error(r.refused); return r; };
const by = (r: ReturnType<typeof check>, key: string) => r.checks.find((c) => c.key === key)!;

describe("a member", () => {
  it("compares gross yielding and net rupture under the selected design method", () => {
    const grossKip = cfsGross(shape("600S162-54")).areaIn2 * G50.fyKsi;
    // Between 2 / 1.67 and 0.90 / 0.75, the governing limit state changes.
    const netKip = grossKip * 1.199;
    const load = { netAreaIn2: netKip / G50.fuKsi, axialLb: -0.8996 * grossKip * 1000, uniformPlf: 0 };
    const lrfd = by(check({ ...load, method: "LRFD" }), "tension");
    expect(lrfd).toMatchObject({ clause: "D3", status: "over" });
    expect(lrfd.capacity).toBeCloseTo(0.75 * netKip * 1000, 5);
    const asd = by(check({ ...load, method: "ASD" }), "tension");
    expect(asd.clause).toBe("D2");
    expect(asd.capacity).toBeCloseTo(grossKip * 1000 / 1.67, 5);
  });

  it("passes with every check made, and the demand is wL2/8 and wL/2", () => {
    const r = check();
    expect(r).toMatchObject({ passes: true, complete: true });
    expect(by(r, "bending").demand).toBeCloseTo((24 * 144) / 8, 6);
    expect(by(r, "shear").demand).toBeCloseTo(144, 6);
  });
  it("adds the axial and grown bending ratios", () => {
    const r = check();
    // Pe = pi^2 x 29500 x 2.860 / 144^2 = 40.2 kip; 1 / (1 - 1.6 x 1 / 40.2) = 1.041.
    expect(by(r, "axial_bending").ratio!).toBeCloseTo(by(r, "compression").ratio! + 1.0415 * by(r, "bending").ratio!, 3);
  });
  it("deflects 5wL4/384EI on the gross section at a low moment", () => {
    // 16.8 plf over 144 in: 5 x 0.0014 x 144^4 / (384 x 29500 x 2.860) = 0.0929 in.
    expect(by(check(), "deflection").demand!).toBeCloseTo(0.0929, 3);
  });
  it("fails over strength, and says what is missing instead of passing it", () => {
    expect(check({ axialLb: 9000 }).passes).toBe(false);
    const open = check({ end: undefined, service: undefined });
    expect(open).toMatchObject({ passes: false, complete: false });
    expect(open.checks.filter((c) => c.status === "not_checked").map((c) => c.key)).toEqual(["end", "end_axial", "deflection"]);
  });
  it("refuses no load, track, and tension with no net area", () => {
    expect(checkCfsMember(member({ axialLb: 0, uniformPlf: 0 }))).toHaveProperty("refused");
    expect(checkCfsMember(member({ designation: "600T125-54" }))).toHaveProperty("refused");
    expect(check({ axialLb: -500, uniformPlf: 0 })).toMatchObject({ passes: false, complete: false });
  });
  it("carries twice the load as a pair", () => {
    const one = check({ axialLb: 0 });
    const two = check({ axialLb: 0, count: 2, uniformPlf: 48, service: { uniformPlf: 33.6, spanOver: 240, source: "test" } });
    expect(two.worst).toBeCloseTo(one.worst!, 9);
    expect(by(two, "bending").capacity).toBeCloseTo(2 * by(one, "bending").capacity!, 6);
  });
});

describe("choosing", () => {
  const { designation: _d, dimensions: _x, ...rest } = member({ axialLb: 4000 });
  it("ranks the lightest that fits first and gives each rejection its reason", () => {
    const rows = selectCfsSection(cfsSelectSchema.parse({ member: rest, candidates: [{ designation: "600S162-97" }, { designation: "600S162-33", fyKsi: 33 }, { designation: "600S162-54" }, { designation: "600T125-54" }] }));
    expect(rows[0]).toMatchObject({ designation: "600S162-54", verdict: "fits", reason: expect.stringMatching(/Confirm a supplier/) });
    expect(rows.find((r) => r.designation === "600S162-33")).toMatchObject({ verdict: "rejected", reason: expect.stringMatching(/\d\.\d\d/) });
    expect(rows.find((r) => r.designation === "600T125-54")!.reason).toMatch(/track/);
  });
  it("leaves out what nobody verified when asked to", () => {
    const rows = selectCfsSection(cfsSelectSchema.parse({ member: rest, verifiedOnly: true, candidates: [{ designation: "600S162-54" }, { designation: "600S162-68", availability: "verified", source: "TEST quote" }] }));
    expect(rows.map((r) => [r.designation, r.verdict])).toEqual([["600S162-68", "fits"], ["600S162-54", "rejected"]]);
  });
  it("tells a machine that can't from one nobody verified", () => {
    const m = { machine: "TEST", kinds: ["stud" as const], depthsIn: [3.5, 6] as [number, number], flangesIn: [1.625], lipIn: 0.5, mils: [33, 43, 54], maxFyKsi: 50, source: "TEST sheet", status: "verified" as const };
    expect(canRoll("600S162-54", 50, m).answer).toBe("can");
    expect(canRoll("800S162-54", 50, m)).toMatchObject({ answer: "cannot", reasons: [expect.stringMatching(/depth/)] });
    expect(canRoll("600S162-54", 50, { ...m, status: "unverified" }).answer).toBe("unverified");
    expect(canRoll("600S162-54", 50, undefined).answer).toBe("unknown");
  });
});

it("screws in shear take the least of tilting, bearing and the screw", () => {
  // Two 43 mil sheets, Fu 45, No. 10 screw: 4.2 x sqrt(0.0451^3 x 0.190) x 45 = 0.789 kip against 2.7 x 0.0451 x 0.19 x 45 = 1.041.
  const input = { head: { thicknessIn: 0.0451, fuKsi: 45 }, far: { thicknessIn: 0.0451, fuKsi: 45 }, screw: { size: "No. 10", diameterIn: 0.19, nominalShearLb: 1500, source: "TEST" }, count: 4, shearLb: 900, loadSource: "test", method: "ASD" as const };
  const r = checkCfsScrews(cfsScrewSchema.parse(input));
  expect(r.capacity).toBeCloseTo((4.2 * Math.sqrt(0.0451 ** 3 * 0.19) * 45 * 1000 * 4) / 3, 3);
  expect(r.status).toBe("ok");
  expect(checkCfsScrews(cfsScrewSchema.parse({ ...input, screw: { ...input.screw, nominalShearLb: 600 } })).capacity).toBeCloseTo(800, 6);
});

describe("sections nobody has to type in", () => {
  it("reads a web under an inch, and still refuses padded forms", () => {
    expect(shape("075U050-54")).toMatchObject({ kind: "channel", depthIn: 0.75 });
    for (const bad of ["0350S162-54", "600S162-054", "0000S162-54"]) expect(parseCfsDesignation(bad).ok).toBe(false);
  });
  it("lists the common families once each, and says the lip is only customary", () => {
    const all = cfsGenericSections();
    // 42 common studs, tracks, channels and furring, and the 3-5/8 and 6 in families in use here (16).
    expect(all).toHaveLength(58);
    expect(new Set(all.map((s) => s.shape.designation)).size).toBe(58);
    expect(all.filter((s) => s.shape.kind === "stud").every((s) => s.shape.basis.lip === "convention")).toBe(true);
    expect(all.every((s) => s.gross.areaIn2 > 0 && s.gross.ixIn4 > s.gross.iyIn4)).toBe(true);
  });
  it("takes a maker's own web, flange and lip over the designation's", () => {
    const p = parseCfsDesignation("350S162-43", { webIn: 3.504, flangeIn: 1.614, lipIn: 0.394 });
    expect(p.ok && p.shape).toMatchObject({ depthIn: 3.504, flangeIn: 1.614, lipIn: 0.394, basis: { depth: "entered", flange: "entered", lip: "entered" } });
  });
});

describe("where a member's load leaves it", () => {
  it("checks an axial load at the end with no transverse load at all", () => {
    const r = check({ uniformPlf: 0, service: undefined, axialLb: 2000 });
    expect(by(r, "end_axial")).toMatchObject({ status: "ok", demand: 2000 });
    expect(by(check({ uniformPlf: 0, service: undefined, end: undefined }), "end_axial").status).toBe("not_checked");
    expect(by(check({ end: { kind: "track", thicknessIn: 0.0566, fuKsi: 65 } }), "end_axial").status).toBe("not_checked");
    expect(by(check({ end: { kind: "track", thicknessIn: 0.0566, fuKsi: 65, seat: { gapIn: 0.25, source: "test" } } }), "end_axial").status).toBe("over");
    expect(by(check({ axialLb: -500, netAreaIn2: 0.4 }), "end_axial").status).toBe("not_checked");
  });
  it("names what a connector end leaves to the connector", () => {
    const r = check({ end: { kind: "connector", source: "clip 7/S-900" } });
    expect(r.passes).toBe(true);
    expect(r.external).toHaveLength(2);
  });
  it("takes a bearing stud out of the curtain wall rule", () => {
    const track = { thicknessIn: 0.0566, fuKsi: 65 };
    // Section G5 over 1.25 in: 4 t^2 Fy (1 - 0.14 sqrt(R/t)) (1 + 0.35 sqrt(N/t)) (1 - 0.02 sqrt(h/t)) = 1.122 kip by hand.
    expect(nominal(studEndInTrack(shape("600S162-54"), G50, track, "interior", 0))).toBeCloseTo(nominal(studInTrack(shape("600S162-54"), G50, track)), 9);
    expect(nominal(studEndInTrack(shape("600S162-54"), G50, track, "interior", 0.5))).toBeCloseTo(1.122, 2);
    expect(nominal(studEndInTrack(shape("800S162-54"), G50, track, "interior", 0.5))).toBeGreaterThan(0.9);
    expect(studEndInTrack(shape("800S162-54"), G50, track, "interior", 0).ok).toBe(false);
  });
  it("checks a load at one place on a header's web, and with its bending", () => {
    const r = check({ designation: "800S162-54", axialLb: 0, concentrated: { loadLb: 500, lengthIn: 1.625 } });
    // 13 t^2 Fy ... = 2.312 kip by hand, over 1.65.
    expect(by(r, "concentrated").capacity).toBeCloseTo(1401, -1);
    expect(by(r, "bending_crippling").capacity).toBeCloseTo(1.33 / 1.7, 6);
  });
  it("adds a held moment to the uniform load's", () => {
    expect(by(check({ momentLbFt: 100 }), "bending").demand).toBeCloseTo((24 * 144) / 8 + 100, 6);
  });
});

describe("a screwed joint", () => {
  const joint = (more: object) => checkCfsScrews(cfsScrewSchema.parse({ head: { thicknessIn: 0.0451, fyKsi: 33, fuKsi: 45 }, far: { thicknessIn: 0.0451, fyKsi: 33, fuKsi: 45 }, screw: { size: "No. 10", diameterIn: 0.19, headIn: 0.4, nominalShearLb: 1500, nominalTensionLb: 2000, source: "TEST" }, count: 1, shearLb: 100, loadSource: "TEST", method: "ASD", ...more }));
  it("says shear alone is not a joint", () => {
    const r = joint({});
    expect(r).toMatchObject({ status: "ok", complete: false, passes: false });
    expect(joint({ edgeIn: 0.5 })).toMatchObject({ complete: true, passes: true });
    expect(joint({ count: 4, edgeIn: 0.5, spacingIn: 0.5 }).joint.find((c) => c.key === "spacing")?.status).toBe("over");
  });
  it("pull-out, pull-over and shear with tension match hand arithmetic", () => {
    const by = Object.fromEntries(joint({ tensionLb: 50, edgeIn: 0.5 }).joint.map((c) => [c.key, c]));
    expect(by.pull_out!.capacity).toBeCloseTo(109.3, 0);
    expect(by.pull_over!.capacity).toBeCloseTo(405.9, 0);
    expect(by.shear_pull_out).toMatchObject({ demand: expect.closeTo(0.2793, 3), capacity: expect.closeTo(1.15 / 2.55, 6), status: "ok" });
    // Equal sheets are outside the tested pull-over range, so the joint stays open.
    expect(by.shear_pull_over!.status).toBe("unsupported");
    expect(screwTension({ thicknessIn: 0.0451, fuKsi: 45 }, { thicknessIn: 0.0451, fuKsi: 45 }, { diameterIn: 0.19, headIn: 0.25, nominalTensionKip: 0 }).pullOver.ok).toBe(false);
  });
});

describe("a strap-braced wall", () => {
  const input = (o: Partial<CfsStrapWallInput> = {}) => cfsStrapWallSchema.parse({
    basis: "seismic", method: "LRFD", heightFt: 9, lengthFt: 8, shearLb: 3000, combination: "TEST", loadSource: "TEST",
    strap: { widthIn: 4, thicknessIn: 0.0451, fyKsi: 33, fuKsi: 45, faces: 1, ry: 1.5, rt: 1.2, source: "TEST" }, strapEnd: { kind: "welded", availableLb: 10_000, source: "TEST" },
    chord: { designation: "600S162-68", count: 2, ...G50, materialSource: "TEST", gravityLb: 1500, leastGravityLb: 800, lyIn: 54, ltIn: 54, bracingSource: "TEST", end: { kind: "connector", source: "TEST hold-down" } },
    holdDown: { availableLb: 9000, stretchIn: 0.1, source: "TEST" }, shearAnchorage: { availableLb: 8000, source: "TEST" }, drift: { amplify: 3.5, limitIn: 2.7, source: "TEST" }, ...o,
  });
  const wall = (o: Partial<CfsStrapWallInput> = {}) => { const r = checkCfsStrapWall(input(o)); if ("refused" in r) throw new Error(r.refused); return r; };
  it("designs everything but the strap for the strap's expected strength", () => {
    const r = wall();
    // Ag Fy = 4 x 0.0451 x 33 = 5.953 kip on a 144.5 in diagonal: 0.9 x 5.953 x 96 / 144.5 = 3.560 kip of shear.
    expect(r.checks.find((c) => c.key === "wall_shear")!.capacity).toBeCloseTo(3559.6, 0);
    expect(r.designTensionLb).toBeCloseTo(8929.8, 0);
    expect(r.chordCompressionLb).toBeCloseTo(6674.2 + 1500, 0);
    expect(r.upliftLb).toBeCloseTo(6674.2 - 800, 0);
    expect(r.checks.find((c) => c.key === "shear_anchorage")!.demand).toBeCloseTo(5932.6, 0);
    expect(r.checks.find((c) => c.key === "chord_bending")!.demand).toBeCloseTo((6674.2 * 3) / 12, 0);
    expect(r.deflectionIn).toBeGreaterThan(0.1846 + 0.1125);
    // All pass but one that isn't said: whether the shear has the building's lean in it. The connector carries the end.
    expect(r.checks.filter((c) => c.status !== "ok" && !c.key.startsWith("chord_end")).map((c) => c.key)).toEqual(["sway"]);
    expect([r.passes, wall({ sway: { kind: "included", source: "TEST" } }).passes]).toEqual([false, true]);
  });
  it("takes the load with overstrength where that is less, and the load itself outside S400", () => {
    expect(wall({ overstrength: { factor: 2, source: "TEST" } }).designTensionLb).toBeCloseTo(Math.min(8929.8, 3000 * (144.499 / 96) * 2), 0);
    expect(wall({ basis: "other" }).designTensionLb).toBeCloseTo(3000 * (144.499 / 96), 0);
  });
  it("wants the strap to stretch before it breaks at its screws", () => {
    const screwed = (netAreaIn2: number, strap = {}) => wall({ strapEnd: { kind: "screwed", netAreaIn2, availableLb: 10_000, source: "TEST" }, strap: { ...input().strap, ...strap } });
    // Rt Fu / Ry Fy = 1.2 x 45 / (1.5 x 33) = 1.09, under 1.2.
    expect(screwed(0.16).checks.find((c) => c.key === "strap_grade")!.status).toBe("over");
    const better = screwed(0.17, { fyKsi: 50, fuKsi: 65, ry: 1.1, rt: 1.1 });
    expect(better.checks.find((c) => c.key === "strap_grade")!.status).toBe("ok");
    expect(better.checks.find((c) => c.key === "strap_net")!.status).toBe("ok");
  });
  it("leaves out nothing: an unstated hold-down, anchorage or drift keeps it open", () => {
    for (const key of ["holdDown", "shearAnchorage", "drift", "strapEnd"] as const) expect(wall({ [key]: undefined })).toMatchObject({ complete: false, passes: false });
  });
  it("refuses a tall wall, ASD loads against expected strength, and factors nobody stated", () => {
    for (const o of [{ lengthFt: 4 }, { method: "ASD" as const }, { strap: { ...input().strap, ry: undefined } }]) expect(checkCfsStrapWall(input(o))).toHaveProperty("refused");
  });
});

it("compares a building with the prescriptive limits, and settles nothing it wasn't told", () => {
  const inside = { stories: 2, storyHeightFt: 9, studLengthFt: 8, meanRoofHeightFt: 26, wind: { mph: 115, exposure: "B" as const }, groundSnowPsf: 25, seismicCategory: "B" as const, floorDeadPsf: 10, floorLivePsf: 40, roofDeadPsf: 12, wallDeadPsf: 10, roofSlopePer12: 6,
    members: [{ member: "studs", requiredMils: 43, providedMils: 54, source: "TEST" }],
    details: Object.fromEntries((["stud_bracing", "track", "headers", "head_and_sill", "braced_walls", "hold_downs", "in_line_framing"] as const).map((k) => [k, "TEST detail"])) };
  const verdict = (o: object = {}) => checkCfsPrescriptive(cfsPrescriptiveSchema.parse({ ...inside, ...o })).verdict;
  expect(verdict()).toBe("inside the limits");
  for (const o of [{ stories: 4 }, { studLengthFt: 10.5 }, { groundSnowPsf: 71 }, { wind: { mph: 170, exposure: "D" } }, { seismicCategory: "F" }, { roofSlopePer12: 2 }, { members: [{ member: "studs", requiredMils: 68, providedMils: 54, source: "TEST" }] }]) expect(verdict(o)).toBe("engineered design");
  for (const o of [{ groundSnowPsf: undefined }, { members: [] }, { details: {} }, { seismicCategory: "D1" }]) expect(verdict(o)).toBe("not settled");
});
