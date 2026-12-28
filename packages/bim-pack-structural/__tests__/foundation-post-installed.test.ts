/**
 * @jest-environment node
 *
 * Anchors put in later, against ACI 318-19 chapter 17: published worked
 * examples, arithmetic by hand, and what a report left short does.
 */
import { anchorConcrete, bondLb, checkConcreteAnchor, concreteAnchorDesignSchema, tensionBreakoutLb, type AnchorForces, type AnchorPlace } from "../src/foundation-depth";
import type { z } from "zod";

type Input = z.input<typeof concreteAnchorDesignSchema>;
const FAR: AnchorPlace = { diameterIn: 0.5, embedIn: 4.5, faceNearIn: Infinity, faceFarIn: Infinity, endLeftIn: Infinity, endRightIn: Infinity, spacingLeftIn: Infinity, spacingRightIn: Infinity, depthIn: 12, shareFt: 0, plateThicknessIn: 0, plateWidthIn: 0, plateEndIn: Infinity, plateSideIn: Infinity };
const REPORT = { name: "synthetic report", number: "ESR-0000", standard: "ACI 355.4" as const, expires: "2030-01-31", checkedOn: "2026-12-26", cracked: true, category: "1" as const, seismic: true, bond: { crackedPsi: 1170, uncrackedPsi: 2390, conditions: "dry hole, temperature range A" } };
const ADHESIVE: Input = { fcPsi: 2500, kind: "adhesive", fyPsi: 92_000, fuPsi: 120_000, ductile: true, report: REPORT, installation: { concreteAgeDays: 28, direction: "down", source: "synthetic" }, aggregateIn: 0.75 };
const load = (x: Partial<AnchorForces> = {}): AnchorForces => ({ upliftLb: 1000, alongLb: 0, acrossLb: 0, sustainedLb: 0, combination: "synthetic", ...x });
const check = (d: Partial<Input> = {}, p: Partial<AnchorPlace> = {}, l: Partial<AnchorForces> = {}) => new Map(checkConcreteAnchor(concreteAnchorDesignSchema.parse({ ...ADHESIVE, ...d }), { ...FAR, ...p }, load(l)).map((i) => [i.key, i]));

/** The bond equations written again from the standard's text, apart from the engine: one anchor at its edges. */
function bondAgain(tau: number, tauUncracked: number, da: number, hef: number, c: readonly [number, number, number, number]): number {
  const cna = 10 * da * Math.sqrt(tauUncracked / 1100), r = c.map((v) => Math.min(v, cna)) as [number, number, number, number];
  const least = Math.min(...c);
  return (((r[0] + r[1]) * (r[2] + r[3])) / (4 * cna * cna)) * (least < cna ? 0.7 + (0.3 * least) / cna : 1) * tau * Math.PI * da * hef;
}

describe("adhesive bond, ACI 318-19 17.6.5", () => {
  it("agrees with the worked example in ICC-ES report ESR-4046", () => {
    // 1/2 in rod, 4-1/2 in deep, f'c 2,500 psi, uncracked, 2,390 psi. Its sheet: Nba = 16,885 lb and 10,975 lb after phi 0.65; Ncb = 11,455 lb and 7,446 lb.
    const r = check({ uncracked: "as the example takes it", report: { ...REPORT, kUncracked: 24 } });
    expect(r.get("tension_bond")!.capacity! / 0.65).toBeCloseTo(16_894, 0);
    expect(Math.abs(r.get("tension_bond")!.capacity! / 10_975 - 1)).toBeLessThan(0.001);
    expect(Math.abs(r.get("tension_breakout")!.capacity! / 7446 - 1)).toBeLessThan(0.001);
  });
  it("agrees with a maker's published output for a sill anchor by an edge, cracked, in an earthquake", () => {
    // 5/8 in rod, 12 in deep, 2 in to the face; 2,220 psi uncracked, 1,170 x 0.99 cracked. The sheet: cNa 8.84 in, ANa 141.4 of 312.5 in2, edge factor 0.768, Nba 27,292 lb, Na 9,484 lb, design 4,623 lb.
    const tau = 1170 * 0.99, p = { ...FAR, diameterIn: 0.625, embedIn: 12, faceNearIn: 2, faceFarIn: 6 };
    const d = concreteAnchorDesignSchema.parse({ ...ADHESIVE, report: { ...REPORT, bond: { crackedPsi: tau, uncrackedPsi: 2220, conditions: "synthetic" } } });
    // The sheet's 141.42 in2 is 2 x 8.84 long by 8 in wide: 2 in to the face and 6 in to the other.
    const b = bondLb(d, p, tau, 2220);
    expect(b.aloneLb).toBeCloseTo(27_292, -1);
    expect(Math.abs(b.areaIn2 / 141.42 - 1)).toBeLessThan(0.006);
    expect(Math.abs(b.lb / 9484 - 1)).toBeLessThan(0.006);
    const q = check({ report: { ...REPORT, bond: { crackedPsi: 1, uncrackedPsi: 2220, conditions: "synthetic" }, seismicValues: { bondPsi: tau } }, seismic: { category: "D", tension: true, shear: false, tensionWay: { way: "overstrength", source: "synthetic" } } }, p);
    expect(Math.abs(q.get("tension_bond")!.capacity! / 4623 - 1)).toBeLessThan(0.006);
  });
  it("agrees with the equations written again, at edges and with neighbors", () => {
    const d = concreteAnchorDesignSchema.parse(ADHESIVE);
    for (const c of [[4, 4, 60, 60], [3, 5, 6, 60], [2, 9, 60, 60]] as const) {
      const p = { ...FAR, diameterIn: 0.625, embedIn: 7, faceNearIn: c[0], faceFarIn: c[1], endLeftIn: c[2], endRightIn: c[3] };
      expect(bondLb(d, p, 1170, 2390).lb).toBeCloseTo(bondAgain(1170, 2390, 0.625, 7, c), 6);
    }
    // Neighbors 8 in off each way: 4 in kept each side of cNa = 9.213 in, so 4 / 9.213 of it.
    const p = { ...FAR, diameterIn: 0.625, embedIn: 7, faceNearIn: 4, faceFarIn: 4 };
    expect(bondLb(d, { ...p, spacingLeftIn: 8, spacingRightIn: 8 }, 1170, 2390).lb / bondLb(d, p, 1170, 2390).lb).toBeCloseTo(4 / (6.25 * Math.sqrt(2390 / 1100)), 6);
  });
  it("holds a load that stays to 0.55 of one anchor's", () => {
    // 1,170 x pi x 0.5 x 4.5 = 8,270 lb. 0.55 x 0.65 x 8,270 = 2,957 lb.
    expect(check({}, {}, { sustainedLb: 2900, upliftLb: 2900 }).get("tension_sustained")?.capacity).toBeCloseTo(2957, 0);
    expect(check({}, {}, { sustainedLb: 2900, upliftLb: 2900 }).get("tension_sustained")?.status).toBe("met");
    expect(check({}, {}, { sustainedLb: 3000, upliftLb: 3000 }).get("tension_sustained")?.status).toBe("over");
    expect(check({}, {}, { sustainedLb: undefined }).get("tension_sustained")?.status).toBe("not_checked");
  });
  it("refuses what the equation or the report doesn't cover", () => {
    const at = (d: Partial<Input>, p: Partial<AnchorPlace> = {}, l: Partial<AnchorForces> = {}) => check(d, p, l).get("tension_bond")?.status;
    expect(at({})).toBe("met");
    expect(at({}, { embedIn: 1.9 })).toBe("not_checked");
    expect(at({}, { embedIn: 10.1 })).toBe("not_checked");
    expect(at({ installation: undefined })).toBe("not_checked");
    expect(at({ installation: { concreteAgeDays: 20, direction: "down", source: "synthetic" } })).toBe("not_checked");
    expect(at({ installation: { concreteAgeDays: 21, direction: "horizontal", source: "synthetic" } })).toBe("not_checked");
    expect(at({ installation: { concreteAgeDays: 21, direction: "horizontal", source: "synthetic" }, report: { ...REPORT, anyDirection: true } })).toBe("met");
    expect(at({ report: { ...REPORT, bond: undefined } })).toBe("not_checked");
    expect(at({ report: { ...REPORT, bond: { uncrackedPsi: 2390, conditions: "synthetic" } } })).toBe("not_checked");
    // Earthquake: the plain bond stress is no answer.
    expect(at({ seismic: { category: "D", tension: true, shear: false } })).toBe("not_checked");
    // In shear alone, pryout still waits for the bond.
    expect(check({ installation: undefined }, {}, { upliftLb: 0, alongLb: 100 }).get("shear_pryout")?.status).toBe("not_checked");
    const both = check({ installation: undefined }, {}, { alongLb: 100 });
    expect(both.get("interaction")?.status).toBe("not_checked");
  });
});

describe("what its report has to say", () => {
  const status = (r: Partial<typeof REPORT> | undefined, d: Partial<Input> = {}) => check({ report: r === undefined ? undefined : { ...REPORT, ...r }, ...d }).get("report")?.status;
  it("asks for its number, standard, last day and cracked concrete", () => {
    expect(status({})).toBe("met");
    for (const k of ["number", "standard", "expires", "checkedOn", "cracked"] as const) expect(status({ [k]: undefined })).toBe("not_checked");
    expect(status(undefined)).toBe("not_checked");
  });
  it("doesn't pass one that ran out, is to the other standard, or is for uncracked concrete alone", () => {
    expect(status({ expires: "2026-12-25" })).toBe("over");
    expect(status({ expires: "2026-12-26" })).toBe("met");
    expect(status({ standard: "ACI 355.2" as never })).toBe("over");
    expect(status({ cracked: false })).toBe("over");
    expect(status({ cracked: false }, { uncracked: "synthetic analysis" })).toBe("met");
    expect(concreteAnchorDesignSchema.safeParse({ ...ADHESIVE, report: { ...REPORT, expires: "2027-02-30" } }).success).toBe(false);
  });
  it("takes earthquake strengths from the earthquake tests", () => {
    const seismic = { category: "D" as const, tension: true, shear: true };
    const q = check({ kind: "expansion", report: { ...REPORT, standard: "ACI 355.2", setBy: "torque", pulloutLb: 5000, steelShearLb: 4000 }, seismic }, {}, { alongLb: 500 });
    expect(q.get("tension_pullout")?.status).toBe("not_checked");
    expect(q.get("shear_steel")?.status).toBe("not_checked");
    const tested = check({ kind: "expansion", report: { ...REPORT, standard: "ACI 355.2", setBy: "torque", pulloutLb: 5000, seismicValues: { pulloutLb: 3000, steelShearLb: 2500 } }, seismic }, {}, { alongLb: 500 });
    // 0.75 x 0.65 x 3,000 = 1,462.5 lb. 0.65 x 2,500 = 1,625 lb.
    expect(tested.get("tension_pullout")?.capacity).toBeCloseTo(1462.5, 6);
    expect(tested.get("shear_steel")?.capacity).toBeCloseTo(1625, 6);
  });
});

describe("limits by kind", () => {
  it("keeps an anchor from the edge, its neighbor and the far face, ACI 17.9", () => {
    const at = (d: Partial<Input>, p: Partial<AnchorPlace>) => check(d, p);
    // Adhesive, 1/2 in: 6 diameters, 3 in, over 1.5 + 0.25 cover and 1.5 in for the aggregate.
    expect(at({}, { faceNearIn: 3, faceFarIn: 9 }).get("edge")).toMatchObject({ status: "met", demand: 3 });
    expect(at({}, { faceNearIn: 2.9, faceFarIn: 9 }).get("edge")?.status).toBe("over");
    expect(at({ aggregateIn: undefined }, { faceNearIn: 9 }).get("edge")?.status).toBe("not_checked");
    const exp = (setBy?: "torque" | "displacement") => ({ kind: "expansion" as const, report: { ...REPORT, standard: "ACI 355.2" as const, ...(setBy ? { setBy } : {}) } });
    expect(at(exp("torque"), { faceNearIn: 4.5 }).get("edge")?.demand).toBe(4);
    expect(at(exp("displacement"), { faceNearIn: 4.5 }).get("edge")).toMatchObject({ demand: 5, status: "over" });
    expect(at(exp(), { faceNearIn: 9 }).get("report")?.status).toBe("not_checked");
    // 4.5 in deep in 6 in of concrete: the most is the greater of 4 in and 2 in.
    expect(at(exp("torque"), { depthIn: 6 }).get("thickness")?.status).toBe("over");
    expect(at({}, { spacingLeftIn: 2.9 }).get("spacing")).toMatchObject({ status: "over", demand: 3 });
    const own = { report: { ...REPORT, least: { spacingIn: 2.5, edgeIn: 2, thicknessIn: 6 } } };
    expect(at(own, { spacingLeftIn: 2.9, faceNearIn: 2.1 }).get("spacing")?.status).toBe("met");
    expect(at(own, { depthIn: 5.9 }).get("thickness")?.status).toBe("over");
  });
  it("holds a screw to 5 to 10 diameters, ACI 17.3.4", () => {
    const d = { kind: "screw" as const, report: { ...REPORT, standard: "ACI 355.2" as const } };
    expect(check(d, { embedIn: 2.4 }).get("screw_depth")?.status).toBe("over");
    expect(check(d, { embedIn: 5.1 }).get("screw_depth_most")?.status).toBe("over");
    expect(check(d, { embedIn: 5 }).get("screw_depth_most")?.status).toBe("met");
  });
  it("counts lightweight concrete by the kind of anchor, and no more than 8,000 psi put in later", () => {
    expect(anchorConcrete({ fcPsi: 9000, lightweight: 0.75, kind: "adhesive", uncracked: undefined })).toMatchObject({ fcPsi: 8000 });
    expect(anchorConcrete({ fcPsi: 9000, lightweight: 0.75, kind: "adhesive", uncracked: undefined }).lambda).toBeCloseTo(0.6, 9);
    expect(anchorConcrete({ fcPsi: 9000, lightweight: 0.75, kind: "adhesive", uncracked: undefined }, "bond").lambda).toBeCloseTo(0.45, 9);
    expect(anchorConcrete({ fcPsi: 9000, lightweight: 0.75, kind: "undercut", uncracked: undefined }).lambda).toBeCloseTo(0.75, 9);
    expect(anchorConcrete({ fcPsi: 9000, lightweight: 1, kind: "adhesive", uncracked: undefined }, "bond").lambda).toBe(1);
    expect(anchorConcrete({ fcPsi: 9000, lightweight: 0.75, kind: "headed", uncracked: undefined })).toMatchObject({ fcPsi: 9000, lambda: 0.75 });
  });
  it("counts splitting near an edge where the concrete isn't cracked, by the standard's distance when the report gives none", () => {
    const d = (r: object) => concreteAnchorDesignSchema.parse({ ...ADHESIVE, kind: "expansion", uncracked: "synthetic", report: { ...REPORT, standard: "ACI 355.2", ...r } });
    const p = { ...FAR, faceNearIn: 9, faceFarIn: 60 };
    // 4 x 4.5 = 18 in. At 9 in: 9 / 18 of it.
    expect(tensionBreakoutLb(d({}), p).lb / tensionBreakoutLb(d({ criticalEdgeIn: 9 }), p).lb).toBeCloseTo(0.5, 9);
  });
  it("takes 0.80 of the steel in shear on a grout pad, and stops cast-in breakout at 25 in", () => {
    const base = check({}, {}, { alongLb: 100 }).get("shear_steel")!.capacity!;
    expect(check({ groutPad: true }, {}, { alongLb: 100 }).get("shear_steel")!.capacity).toBeCloseTo(0.8 * base, 6);
    expect(check({ kind: "headed", headAreaIn2: 1, report: undefined }, { embedIn: 26, depthIn: 40 }).get("tension_breakout")?.status).toBe("not_checked");
  });
});
