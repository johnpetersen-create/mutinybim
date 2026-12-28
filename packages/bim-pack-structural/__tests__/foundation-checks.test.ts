/**
 * @jest-environment node
 *
 * checkFoundation past dead and live load, each number worked by hand from the
 * footing's own size: moments, uplift, sliding, overturning, plain concrete,
 * concentrated loads on strips, combined pads, bars to pedestals, settlement
 * and what it says when something isn't stated.
 */
import { checkFoundation, differentialSettlement, foundationDesignSchema, planFoundation, type FoundationCheck, type FoundationDesign, type FoundationPlanInputs } from "@permitzip/bim-pack-structural";

const IN = 25.4;
const p = (x: number, y: number) => ({ x: x * IN, y: y * IN });
type In = FoundationPlanInputs;
/** A 40 ft wall on a strip, with or without an 8 in stem wall, 2 ft down. */
const strip = (widthIn: number, thickIn: number, stem = true): In["walls"][number] => ({
  wall: { id: "w", label: "Wall", start: p(0, 0), end: p(480, 0), thicknessMm: 5.5 * IN, baseMm: 0 },
  strip: { widthMm: widthIn * IN, thicknessMm: thickIn * IN, topMm: stem ? -24 * IN : 0, endMm: 0 }, ...(stem ? { stem: { thicknessMm: 8 * IN } } : {}),
});
const pad = (id: string, x: number, sideIn: number, thickIn: number): In["columns"][number] => ({
  column: { id, label: id, at: p(x, 500), rotationDeg: 0, baseMm: 0 }, pad: { widthMm: sideIn * IN, depthMm: sideIn * IN, thicknessMm: thickIn * IN, topMm: -24 * IN }, pedestal: { widthMm: 12 * IN, depthMm: 12 * IN },
});
const base: FoundationDesign = { allowableBearingPsf: 2000, soilSource: "Synthetic soil", loadSource: "Synthetic", fcPsi: 3000, strip: { transverse: { size: "#4", spacingIn: 9 }, longitudinal: { size: "#4", count: 3 } }, pad: { size: "#5", count: 6 }, loading: { edition: "2016", source: "Synthetic" } };
const run = (input: Partial<In>, design: Partial<FoundationDesign>, kind: "concrete" | "masonry" | null = null) => {
  const plan = planFoundation({ walls: [], columns: [], ...input });
  expect(plan.findings.filter((f) => f.severity === "error")).toEqual([]);
  return { plan, checks: checkFoundation(plan, foundationDesignSchema.parse({ ...base, ...design }), () => kind) };
};
const item = (c: FoundationCheck, key: string) => c.items.find((i) => i.key === key);
const stable = { friction: 0.4, factor: 1.5, source: "Synthetic" };

describe("moments, uplift and sliding", () => {
  // 6 ft by 6 ft by 1 ft pad: 36 sq ft x 150 = 5,400 lb.
  it("finds a pad's soil pressure under a wind moment, and its contact when it lifts", () => {
    const { checks: [c] } = run({ columns: [pad("c", 0, 72, 12)] }, { stability: stable, loads: { c: { dead: 12600, live: 0, moment: { wind: 20000 } } } });
    // D + 0.6W: 18,000 lb and 12,000 lb-ft on S = 36 ft3: 500 + 333 = 833 psf.
    // 0.6D + 0.6W: 10,800 lb, e = 1.111 ft over L/6 = 1: 2P/(3B(L/2 - e)) = 21,600/(18 x 1.8889) = 635 psf, 5.667 ft of 6 in contact.
    expect(item(c!, "bearing")!.ratio).toBeCloseTo((500 + 1000 / 3) / 2000, 5);
    expect(c!.bearingPsf).toBe(833);
    expect(c!.contact).toBeCloseTo((3 * (3 - 12000 / 10800)) / 6, 5);
    // Overturning: 1.5 x 12,000 against 10,800 x 3.
    expect(item(c!, "overturning")!.ratio).toBeCloseTo(18000 / 32400, 5);
    expect(item(c!, "overturning")!.combination).toMatch(/0\.6D/);
  });

  it("holds a pad down by its weight, and says when it can't", () => {
    // 0.6D + 0.6W: up 0.6 x 9,000 = 5,400; down 0.6 x (6,000 + 5,400) = 6,840.
    const ok = run({ columns: [pad("c", 0, 72, 12)] }, { loads: { c: { dead: 6000, live: 0, wind: -9000 } } }).checks[0]!;
    expect(item(ok, "uplift")!.ratio).toBeCloseTo(5400 / 6840, 5);
    const lifts = run({ columns: [pad("c", 0, 72, 12)] }, { loads: { c: { dead: 6000, live: 0, wind: -12000 } } }).checks[0]!;
    expect(lifts.status).toBe("over");
    expect(item(lifts, "uplift")).toMatchObject({ status: "over", words: expect.stringContaining("360 lb more upward than down") });
  });

  it("slides at the stated friction and safety factor, and doesn't assume them", () => {
    // 0.6D + 0.6W: 0.6 x (1,000 + 300) = 780 lb/ft down; 1.5 x 0.6 x 200 = 180 against 0.4 x 780 = 312.
    const loads = { w: { dead: 1000, live: 0, lateral: { wind: 200 } } };
    const c = run({ walls: [strip(24, 12)] }, { stability: stable, loads }).checks[0]!;
    expect(item(c, "sliding")!.ratio).toBeCloseTo(180 / 312, 5);
    // The force acts at the top of a 1 ft footing: 120 lb-ft at the bottom, held by 780 x 1.
    expect(item(c, "overturning")!.ratio).toBeCloseTo((1.5 * 120) / 780, 5);
    const bare = run({ walls: [strip(24, 12)] }, { loads }).checks[0]!;
    expect(item(bare, "sliding")).toMatchObject({ status: "not_checked", words: expect.stringContaining("state the friction") });
    expect(bare.status).not.toBe("ok");
  });

  it("won't combine wind with no ASCE 7 edition", () => {
    expect(run({ columns: [pad("c", 0, 72, 12)] }, { loading: undefined, loads: { c: { dead: 6000, live: 0, wind: 1 } } }).checks[0]).toMatchObject({ status: "not_checked", why: expect.stringContaining("ASCE 7 edition") });
  });
});

describe("plain concrete", () => {
  it("checks a plain strip under a stem wall", () => {
    // 20 in wide, 8 in thick, 8 in stem, 1,000 D + 500 L: qu = 2,000/240 = 8.333 psi. Arm 6 in: 1,800 lb-in/ft
    // against 0.6 x 5 x sqrt(3,000) x 12 x 6^2/6 = 11,830. The shear section is h off the face, past the edge.
    const c = run({ walls: [strip(20, 8)] }, { strip: undefined, plain: { seismicCategory: "B" }, loads: { w: { dead: 1000, live: 500 } } }).checks[0]!;
    expect(item(c, "c:plain_flexure")!.ratio).toBeCloseTo(1800 / (0.6 * 5 * Math.sqrt(3000) * 72), 4);
    expect(item(c, "c:plain_shear")!.ratio).toBe(0);
    expect(c.status).toBe("ok");
  });

  it("refuses it in high seismic but for a stud house, and under 8 in", () => {
    const plain = (o: object, thick = 8) => run({ walls: [strip(20, thick)] }, { strip: undefined, loads: { w: { dead: 1000, live: 500 } }, plain: { seismicCategory: "D", ...o } }).checks[0]!;
    expect(plain({})).toMatchObject({ concrete: "not_checked", why: expect.stringContaining("14.1.4") });
    expect(plain({ studHouse: true }).status).toBe("ok");
    expect(item(plain({ studHouse: true }, 6), "c:plain_thickness")).toMatchObject({ status: "over" });
  });
});

describe("concentrated loads on a strip", () => {
  const spring = { subgrade: { pci: 100, source: "Synthetic" } };
  const at = (atFt: number, o: Partial<FoundationDesign> = {}) => run({ walls: [strip(20, 12)] }, { ...spring, ...o, loads: { w: { dead: 500, live: 0, points: [{ atFt, dead: 4000, live: 4000 }] } } }).checks[0]!;
  it("matches a long beam on springs away from the ends, and presses harder at one", () => {
    // Hetenyi, infinite beam: under the load, pressure P B/(2 b) and moment P/(4 B), with B = (k b/(4 E I))^(1/4).
    const [b, h, k] = [20, 12, 100], beta = ((k * b) / (4 * 57000 * Math.sqrt(3000) * ((b * h ** 3) / 12))) ** 0.25;
    const mid = at(20), service = ((8000 * beta) / (2 * b) + (500 + (b / 12) * 150) / 12 / b) * 144;
    expect(mid.bearingPsf! / service).toBeCloseTo(1, 1);
    expect(mid.bearingPsf! / service).toBeGreaterThan(0.98);
    const mu = (1.2 * 4000 + 1.6 * 4000) / (4 * beta), said = Number(/Mu = ([\d,]+)/.exec(item(mid, "c:along_bottom")!.words)![1]!.replace(/,/g, "")) * 12;
    expect(said / mu).toBeGreaterThan(0.93);
    expect(said / mu).toBeLessThan(1.02);
    expect(at(0.5).bearingPsf!).toBeGreaterThan(mid.bearingPsf! * 2);
    // At a free end the strip bends the other way, with no top bars to hold it.
    expect(item(at(0.5), "c:along_top")!.ratio!).toBeGreaterThan(item(mid, "c:along_top")!.ratio!);
  });
  it("carries the concentrated load into factored soil pressure", () => {
    const bearingStrength = { nominalPsf: 2000, phi: 0.5, source: "Synthetic" };
    const checked = item(at(20, { bearingStrength }), "bearing_strength")!;
    // The uniform pressure alone is just 630 psf. Include the point reaction.
    const beta = ((100 * 20) / (4 * 57000 * Math.sqrt(3000) * ((20 * 12 ** 3) / 12))) ** 0.25;
    const peak = 1.2 * 750 / (20 / 12) + (1.2 + 1.6) * 4000 * beta / (2 * 20) * 144;
    expect(checked.status).toBe("over");
    expect(checked.ratio! * 1000 / peak).toBeCloseTo(1, 1);
    expect(item(at(20, { bearingStrength, subgrade: undefined }), "bearing_strength")!.status).toBe("not_checked");
  });
  it("won't guess the soil's spring", () => {
    const c = at(20, { subgrade: undefined });
    expect(item(c, "points")).toMatchObject({ status: "not_checked", words: expect.stringContaining("subgrade reaction") });
    expect(c.status).not.toBe("ok");
  });
});

describe("a pad under two columns", () => {
  const cols = (gapIn: number, padIn: number, shiftIn = 0): Partial<In> => ({ combined: [{ columns: [0, gapIn].map((x, i) => ({ column: { id: `c${i}`, label: `c${i}`, at: p(x, 0), rotationDeg: 0, baseMm: 0 }, pedestal: { widthMm: 12 * IN, depthMm: 12 * IN } })), pad: { widthMm: padIn * IN, depthMm: 60 * IN, thicknessMm: 18 * IN, topMm: -24 * IN }, ...(shiftIn ? { shiftMm: shiftIn * IN } : {}) }] });
  const bars = { combined: { bottom: { size: "#5", count: 6 }, top: { size: "#5", count: 6 }, across: { size: "#5", spacingIn: 8 } } } as const;
  it("works out both columns on one stiff pad: the soil by statics, the moment between them by hand", () => {
    // 12 ft pad, columns at 2 and 10 ft, 20 k each: 1.4D = 28 k each, w = 56/12 = 4.667 k/ft.
    // Midspan M = w 6^2/2 - 28 x 4 = -28 k-ft (tension on top); under a column w 2^2/2 = 9.33 k-ft less nothing.
    const c = run(cols(96, 144), { ...bars, loads: { c0: { dead: 20000, live: 0 }, c1: { dead: 20000, live: 0 } } }).checks[0]!;
    expect(c.kind).toBe("combined");
    expect(c.bearingPsf).toBe(Math.round(40000 / 60 + 1.5 * 150));
    expect(item(c, "c:along_top")!.words).toContain("Mu = 28,000 lb-ft");
    expect(item(c, "c:along_bottom")!.words).toMatch(/Mu = 9,3\d\d lb-ft/);
    expect(c.items.map((i) => i.key)).toEqual(expect.arrayContaining(["c:along_shear", "c:punching", "c:across", "c:across_shear", "c:across_development", "c:pedestal_bearing"]));
  });
  it("tips toward the heavier column until the pad is shifted under it", () => {
    const loads = { c0: { dead: 10000, live: 0 }, c1: { dead: 30000, live: 0 } };
    const even = run(cols(96, 144), { ...bars, loads }).checks[0]!, moved = run(cols(96, 192, 24), { ...bars, loads }).checks[0]!;
    // The loads' center is 2 ft past the middle: the shifted pad is pressed evenly.
    expect(moved.bearingPsf).toBe(Math.round(40000 / 80 + 225));
    // 12 ft pad: 40 k at 2 ft plus 13.5 k at 0: e = 80/53.5; (53.5/60)(1 + 6e/12).
    expect(even.bearingPsf).toBe(Math.round((53500 / 60) * (1 + (6 * (80 / 53.5)) / 12)));
  });
  it("needs every column's load and the pad's bars", () => {
    expect(run(cols(96, 144), { ...bars, loads: { c0: { dead: 1, live: 0 } } }).checks[0]).toMatchObject({ status: "not_checked", why: expect.stringContaining("every column") });
    expect(run(cols(96, 144), { loads: { c0: { dead: 9000, live: 0 }, c1: { dead: 9000, live: 0 } } }).checks[0]).toMatchObject({ concrete: "not_checked", why: expect.stringContaining("top and bottom") });
  });
});

describe("what else a footing is asked", () => {
  it("wants bars into the pedestal, and counts the ones stated", () => {
    const loads = { c: { dead: 20000, live: 10000 } };
    // 0.005 x 144 = 0.72 in2: four #4 give 0.80, four #3 give 0.44.
    expect(item(run({ columns: [pad("c", 0, 72, 14)] }, { loads, dowels: { size: "#4", count: 4 } }).checks[0]!, "c:dowels")!.ratio).toBeCloseTo(0.9, 5);
    expect(item(run({ columns: [pad("c", 0, 72, 14)] }, { loads, dowels: { size: "#3", count: 4 } }).checks[0]!, "c:dowels")!.status).toBe("over");
    expect(run({ columns: [pad("c", 0, 72, 14)] }, { loads }).checks[0]!.open.join()).toMatch(/0\.72 in2/);
  });

  it("settles by the soil profile stated, and compares neighbors", () => {
    const layers = [{ fromFt: 0, toFt: 6, modulusKsf: 200 }];
    const two = { columns: [pad("a", 0, 72, 12), pad("b", 240, 72, 12)] }, loads = { a: { dead: 36000, live: 0 }, b: { dead: 18000, live: 0 } };
    const { plan, checks } = run(two, { loads, settlement: { layers, source: "Synthetic", differentialIn: 0.05 } });
    // The stress under a is twice that under b, so it settles twice as far.
    expect(checks[0]!.settlementIn! / checks[1]!.settlementIn!).toBeCloseTo(2, 6);
    const [d] = differentialSettlement(plan, checks);
    expect(d!.overFt).toBeCloseTo(20, 6);
    expect(d!.inches).toBeCloseTo(checks[1]!.settlementIn!, 6);
    expect(checks.every((c) => item(c, "differential")!.status === "over" && c.status === "over")).toBe(true);
    expect(run(two, { loads }).checks.every((c) => c.settlementIn === null)).toBe(true);
  });

  it("keeps a strength-level soil resistance beside the allowable one", () => {
    // 20 x 12 in strip: 250 lb/ft. 1.4D governs over 1.2D: 1.4 x 1,250/1.667 = 1,050 psf against 0.5 x 4,000.
    const c = run({ walls: [strip(20, 12)] }, { loads: { w: { dead: 1000, live: 0 } }, bearingStrength: { nominalPsf: 4000, phi: 0.5, source: "Synthetic" } }).checks[0]!;
    expect(item(c, "bearing")!.ratio).toBeCloseTo(750 / 2000, 5);
    expect(item(c, "bearing_strength")!.ratio).toBeCloseTo(1050 / 2000, 5);
  });

  it("asks more of everything as the load grows", () => {
    for (const key of ["bearing", "c:flexure", "c:one_way_shear"]) {
      const at = (dead: number) => item(run({ walls: [strip(36, 10)] }, { loads: { w: { dead, live: 0 } } }).checks[0]!, key)?.ratio ?? 0;
      expect(at(4000)).toBeGreaterThanOrEqual(at(2000));
    }
  });
});
