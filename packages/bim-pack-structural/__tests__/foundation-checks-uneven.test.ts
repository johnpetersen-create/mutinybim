/**
 * @jest-environment node
 *
 * Footings that press unevenly: bent both ways with a corner lifted, irregular
 * outlines, pads that aren't rigid on their soil, and settlement under all of
 * them at once. And the bars that carry strips round corners and down steps.
 */
import { checkFoundation, checkJunctions, foundationDesignSchema, junctionOf, planFoundation, type FoundationCheck, type FoundationDesign, type FoundationPlan, type FoundationPlanInputs } from "@permitzip/bim-pack-structural";
import { crackedEi, grossEi, stripOnSprings } from "../src/foundation-layout/footing-engine";

const IN = 25.4;
const p = (x: number, y: number) => ({ x: x * IN, y: y * IN });
type In = FoundationPlanInputs;
const pad = (id: string, x: number, w: number, thick: number, outline?: readonly (readonly [number, number])[]): In["columns"][number] => ({
  column: { id, label: id, at: p(x, 500), rotationDeg: 0, baseMm: 0 }, pad: { widthMm: w * IN, depthMm: w * IN, thicknessMm: thick * IN, topMm: -24 * IN, ...(outline ? { outline: outline.map(([a, b]) => p(a, b)) } : {}) }, pedestal: { widthMm: 12 * IN, depthMm: 12 * IN },
});
const base: FoundationDesign = { allowableBearingPsf: 2000, soilSource: "Synthetic soil", loadSource: "Synthetic", fcPsi: 3000, fyPsi: 60000, strip: { transverse: { size: "#4", spacingIn: 9 }, longitudinal: { size: "#4", count: 3 } }, pad: { size: "#5", count: 6 }, loading: { edition: "2016", source: "Synthetic" }, stability: { friction: 0.4, factor: 1.5, source: "Synthetic" } };
const run = (input: Partial<In>, design: Partial<FoundationDesign>): { plan: FoundationPlan; checks: FoundationCheck[] } => {
  const plan = planFoundation({ walls: [], columns: [], ...input });
  expect(plan.findings.filter((f) => f.severity === "error")).toEqual([]);
  return { plan, checks: checkFoundation(plan, foundationDesignSchema.parse({ ...base, ...design }), () => null) };
};
const item = (c: FoundationCheck | undefined, key: string) => c?.items.find((i) => i.key === key);

describe("a pad bent both ways", () => {
  it("is worked out with a corner lifted", () => {
    // 6 ft x 1 ft pad: 12,600 + 5,400 = 18,000 lb. D + 0.6W: 0.6 x 25,000 = 15,000 lb-ft each way, e = 0.833 ft: past the kern both ways together.
    const c = run({ columns: [pad("c", 0, 72, 12)] }, { loads: { c: { dead: 12600, moment: { wind: 25000 }, momentAcross: { wind: 25000 } } } }).checks[0]!;
    expect(c.items.some((i) => i.key === "bearing_two_way" || i.key === "c:two_way")).toBe(false);
    expect(c.contact!).toBeLessThan(1);
    // More than the straight formula, 500(1 + 2 x 6 x 0.833/6) = 1,333 psf, which would have the soil pull.
    expect(c.bearingPsf!).toBeGreaterThan(500 * (1 + (6 * 0.8333 * 2) / 6));
  });
  it("won't pass concrete it couldn't work out", () => {
    // 1.0W on 0.9D tips it: the factored footing has no pressure to design for.
    const c = run({ columns: [pad("c", 0, 72, 12)] }, { loads: { c: { dead: 6000, moment: { wind: 33000 } } } }).checks[0]!;
    expect(item(c, "c:stands")).toMatchObject({ status: "not_checked", words: expect.stringContaining("doesn't stand") });
    expect(c.status).not.toBe("ok");
    const strip = run({ walls: [{ wall: { id: "w", label: "Wall", start: p(0, 0), end: p(480, 0), thicknessMm: 5.5 * IN, baseMm: 0 }, strip: { widthMm: 24 * IN, thicknessMm: 12 * IN, topMm: 0, endMm: 0 } }] }, { loads: { w: { dead: 600, moment: { wind: 850 } } } }).checks[0]!;
    expect(item(strip, "c:stands")).toMatchObject({ status: "not_checked" });
  });
});

describe("an irregular pad", () => {
  const L = [[-24, -24], [48, -24], [48, 12], [12, 12], [12, 48], [-24, 48]] as const;
  it("presses about its own middle, off the column", () => {
    const c = run({ columns: [pad("c", 0, 72, 14, L)] }, { loads: { c: { dead: 20000 } } }).checks[0]!;
    // Areas 6x3 at (1, -0.5) and 3x3 at (-0.5, 2.5): middle (0.5, 0.5). Weight 27 x 175 = 4,725 lb there; the column pulls back to 0.
    // About the middle, each way alike: Ixx and Ixy summed over the two rectangles.
    const w = 20000, own = 27 * 175, ix = (3 * 6 ** 3) / 12 + 18 * 0.5 ** 2 + (3 * 3 ** 3) / 12 + 9 * 1 ** 2, ixy = 18 * 0.5 * -1 + 9 * -1 * 2, m = -0.5 * w;
    // By symmetry the pressure is a + b(x + y), with b(Ixx + Ixy) = M.
    const b = m / (ix + ixy), at = (x: number, y: number) => (w + own) / 27 + b * (x - 0.5 + y - 0.5), corner = Math.max(at(-2, -2), at(4, -2), at(1, 1), at(-2, 4));
    expect(c.contact).toBeCloseTo(1, 6);
    expect(c.bearingPsf! / corner).toBeCloseTo(1, 3);
    expect(c.open.join()).toContain("inside corner");
    // At the pedestal's face: what lies past x = 0.5 ft is 3.5 x 3 ft and 0.5 x 3 ft.
    expect(item(c, "c:flexure")!.words).toMatch(/over 72\.00 in|over 36\.00 in/);
    expect(item(c, "c:punching") ?? item(c, "c:punching_edge")).toBeDefined();
  });
  it("is the rectangle's answer when the outline is one", () => {
    const loads = { c: { dead: 20000, live: 5000 } }, square = [[-36, -36], [36, -36], [36, 36], [-36, 36]] as const, a = run({ columns: [pad("c", 0, 72, 14)] }, { loads }).checks[0]!, b = run({ columns: [pad("c", 0, 72, 14, square)] }, { loads }).checks[0]!;
    expect(b.bearingPsf).toBe(a.bearingPsf);
    expect(item(b, "c:flexure")!.ratio! / item(a, "c:flexure_y")!.ratio!).toBeCloseTo(1, 1);
    expect(item(b, "c:one_way_shear")!.ratio! / item(a, "c:one_way_shear_y")!.ratio!).toBeCloseTo(1, 1);
  });
  it("counts bars cut short by a trimmed side for what they can develop", () => {
    const loads = { c: { dead: 20000 } }, trimmed = [[-36, -36], [14, -36], [14, 36], [-36, 36]] as const, c = run({ columns: [pad("c", 0, 72, 14, trimmed)] }, { loads }).checks[0]!;
    expect(c.status).not.toBe("not_checked");
    expect(item(c, "c:flexure")!.ratio!).toBeGreaterThan(0);
  });
  it("refuses an outline that crosses itself or misses the column", () => {
    const of = (o: readonly (readonly [number, number])[]) => planFoundation({ walls: [], columns: [pad("c", 0, 72, 14, o)] }).findings.map((f) => f.code);
    expect(of([[-36, -36], [36, 36], [36, -36], [-36, 36]])).toContain("pad-shape");
    expect(of([[10, -36], [36, -36], [36, 36], [10, 36]])).toContain("off-pad");
  });
});

describe("a pad that isn't rigid", () => {
  const two = (lengthIn: number, thick: number): Partial<In> => ({ combined: [{ columns: [0, 96].map((x, i) => ({ column: { id: `c${i}`, label: `c${i}`, at: p(x, 0), rotationDeg: 0, baseMm: 0 }, pedestal: { widthMm: 12 * IN, depthMm: 12 * IN } })), pad: { widthMm: lengthIn * IN, depthMm: 48 * IN, thicknessMm: thick * IN, topMm: -24 * IN } }] });
  const bars = { combined: { bottom: { size: "#5", count: 6 }, top: { size: "#5", count: 6 }, across: { size: "#5", spacingIn: 8 } } } as const, loads = { c0: { dead: 20000 }, c1: { dead: 20000 } };
  const at = (pci: number | null, thick = 18) => run(two(144, thick), { ...bars, loads, ...(pci ? { subgrade: { pci, source: "Synthetic" } } : {}) }).checks[0]!;
  it("needs the soil's stiffness before it is called rigid", () => {
    expect(item(at(null), "rigid")).toMatchObject({ status: "not_checked", words: expect.stringMatching(/rigid only on soil no stiffer than \d+ lb\/in3/) });
    // lambda L = 144 (k/(4 x 0.25 Ec h^3/12))^(1/4) = pi/4 at k = 0.25 Ec x 18^3/3 (pi/576)^4.
    const limit = ((0.25 * 57_000 * Math.sqrt(3000) * 18 ** 3) / 3) * (Math.PI / 576) ** 4;
    expect(item(at(limit * 0.99), "rigid")!.status).toBe("ok");
    expect(item(at(limit * 1.01), "rigid")).toBeUndefined();
    expect(at(limit * 1.01).open.join()).toContain("strip on soil springs");
  });
  it("is worked out on soil springs past that, whole and cracked, whichever asks more", () => {
    const c = at(150), cols = [{ at: 24, load: 20000 }, { at: 120, load: 20000 }], runs = [grossEi(48, 18, 3000), crackedEi(48, 18, 3000)].map((ei) => stripOnSprings(144, 48, ei, 150, 0, cols));
    expect(c.bearingPsf).toBe(Math.round(Math.max(...runs.map((r) => r.maxPressure)) * 144 + 1.5 * 150));
    expect(Number(/Mu = ([\d,]+)/.exec(item(c, "c:along_top")!.words)![1]!.replace(/,/g, "")) / ((-1.4 * Math.min(...runs.map((r) => r.hog.moment))) / 12)).toBeCloseTo(1, 3);
    expect(c.bearingPsf!).toBeGreaterThan(at(1).bearingPsf!);
  });
  it("applies the factored resistance to the peak spring pressure for single and shared pads", () => {
    const bearingStrength = { nominalPsf: 2200, phi: 0.5, source: "Synthetic" };
    const single = run({ columns: [pad("c", 0, 96, 10)] }, { bearingStrength, subgrade: { pci: 200, source: "Synthetic" }, loads: { c: { dead: 40000 } } }).checks[0]!;
    const shared = run(two(144, 18), { ...bars, loads, bearingStrength, subgrade: { pci: 150, source: "Synthetic" } }).checks[0]!;
    // Only D acts. The peak under 1.4D must be 1.4 times that under D,
    // including the weight and the extra demand from bending on the soil.
    for (const c of [single, shared]) {
      const factored = item(c, "bearing_strength")!;
      expect(factored.status).toBe("over");
      expect(factored.ratio! * 1100 / 1.4).toBeCloseTo(item(c, "bearing")!.ratio! * 2000, 4);
    }
  });
  it("raises a thin single pad's pressure under its column", () => {
    const thin = (pci: number) => run({ columns: [pad("c", 0, 96, 10)] }, { subgrade: { pci, source: "Synthetic" }, loads: { c: { dead: 40000 } } }).checks[0]!;
    expect(thin(1).bearingPsf).toBe(Math.round(40000 / 64 + 125));
    expect(thin(200).bearingPsf!).toBeGreaterThan(thin(1).bearingPsf! * 1.05);
    expect(thin(200).open.join()).toContain("isn't rigid");
  });
});

describe("settlement where the pressure is uneven", () => {
  const soilOf = (o: object) => ({ settlement: { layers: [{ fromFt: 0, toFt: 4, modulusKsf: 200 }, { fromFt: 4, toFt: 12, modulusKsf: 300 }], source: "Synthetic", ...o } });
  it("won't use the average of an eccentric load, and leans it by the elastic way", () => {
    const loads = { a: { dead: 30000, moment: { dead: 20000 } } };
    const spread = run({ columns: [pad("a", 0, 72, 14)] }, { ...soilOf({ limitIn: 1 }), loads }).checks[0]!;
    expect(item(spread, "settlement")).toMatchObject({ status: "not_checked", words: expect.stringContaining('method: "elastic"') });
    const c = run({ columns: [pad("a", 0, 72, 14)] }, { ...soilOf({ method: "elastic", limitIn: 1, tiltLimit: 1 / 300 }), loads }).checks[0]!, even = run({ columns: [pad("a", 0, 72, 14)] }, { ...soilOf({ method: "elastic" }), loads: { a: { dead: 30000 } } }).checks[0]!;
    expect(c.settlementIn! / even.settlementIn!).toBeCloseTo(1, 1);
    expect(even.tilt!).toBeCloseTo(0, 9);
    expect(c.tilt!).toBeGreaterThan(1 / 5000);
    expect(item(c, "tilt")!.ratio).toBeCloseTo(c.tilt! * 300, 9);
    const steep = run({ columns: [pad("a", 0, 72, 14)] }, { ...soilOf({ method: "elastic", tiltLimit: 1 / 100000 }), loads }).checks[0]!;
    expect(steep).toMatchObject({ status: "over", why: expect.stringContaining("Leans 1 in") });
  });
  it("sinks a pad farther beside another, and is one-dimensional under a wide one", () => {
    const loads = { a: { dead: 30000 }, b: { dead: 30000 } }, alone = run({ columns: [pad("a", 0, 72, 14)] }, { ...soilOf({ method: "elastic" }), loads: { a: loads.a } }).checks[0]!, pair = (x: number) => run({ columns: [pad("a", 0, 72, 14), pad("b", x, 72, 14)] }, { ...soilOf({ method: "elastic" }), loads }).checks[0]!;
    expect(pair(84).settlementIn!).toBeGreaterThan(alone.settlementIn! * 1.05);
    expect(pair(84).tilt!).toBeGreaterThan(0);
    expect(pair(2400).settlementIn! / alone.settlementIn!).toBeCloseTo(1, 3);
    // 60 ft wide over a foot of soil: q H/M with no spread. 3,600,000/3,600 = 1,000 psf, 1 ft at 200 ksf: 0.06 in. Edges carry half: a little less on average.
    const wide = run({ columns: [pad("a", 0, 720, 40)] }, { settlement: { method: "elastic", layers: [{ fromFt: 0, toFt: 1, modulusKsf: 200 }], source: "Synthetic" }, loads: { a: { dead: 3_600_000 } } }).checks[0]!;
    expect(wide.settlementIn!).toBeLessThan(0.06);
    expect(wide.settlementIn!).toBeGreaterThan(0.059);
  });
  it("needs every neighbor's load", () => {
    const [a] = run({ columns: [pad("a", 0, 72, 14), pad("b", 84, 72, 14)] }, { ...soilOf({ method: "elastic", limitIn: 1 }), loads: { a: { dead: 30000 } } }).checks;
    expect(item(a, "settlement")).toMatchObject({ status: "not_checked", words: expect.stringContaining("every footing") });
    expect(a!.settlementIn).toBeNull();
  });
});

describe("bars where strips meet", () => {
  const wall = (id: string, a: [number, number], b: [number, number], topIn: number, legIn?: number): In["walls"][number] => ({ wall: { id, label: id, start: p(...a), end: p(...b), thicknessMm: 5.5 * IN, baseMm: 0 }, strip: { widthMm: 24 * IN, thicknessMm: 12 * IN, topMm: topIn * IN, ...(legIn ? { legMm: legIn * IN } : {}) }, stem: { thicknessMm: 8 * IN } });
  const joints = (walls: In["walls"], junctions?: FoundationDesign["junctions"], more: Partial<FoundationDesign> = {}) => { const plan = planFoundation({ walls, columns: [] }); expect(plan.complete).toBe(true); return checkJunctions(plan, foundationDesignSchema.parse({ ...base, ...more, ...(junctions ? { junctions } : {}) })); };
  const corner = [wall("a", [0, 0], [240, 0], -24), wall("b", [240, 0], [240, 240], -24)];
  // A Class B lap of #4 in 3,000 psi: 1.3 x 13.15 = 17.09 in.
  const LAP = 1.3 * (3 / 40) * (60_000 / Math.sqrt(3000)) * (0.8 / 2.5) * 0.5;
  it("laps corner bars past the other strip's face", () => {
    // A 40 in leg less the 24 in strip and 3 in of cover on its far side: 40 - 21 = 19 in.
    const [c] = joints(corner, { corner: { size: "#4", count: 3, legIn: 40 } });
    expect(c!.items.find((i) => i.key === "j:lap")!.ratio).toBeCloseTo(LAP / 19, 5);
    expect(c!.status).toBe("ok");
    // Three bars, 80 in each: 20 ft at 0.681 lb/ft.
    expect(c!.bars).toEqual([{ size: "#4", count: 3, lengthFt: expect.closeTo(20, 9), weightLb: expect.closeTo((20 * 0.2 * 490) / 144, 6) }]);
    expect(joints(corner, { corner: { size: "#4", count: 3, legIn: 36 } })[0]!.status).toBe("over");
    expect(joints(corner, { corner: { size: "#4", count: 2, legIn: 40 } })[0]!.why).toContain("0.40 in2 where the strips have 0.60");
  });
  it("reads not checked until the bars are stated, and has nothing to carry where there are none", () => {
    expect(joints(corner)[0]).toMatchObject({ kind: "corner", status: "not_checked", why: expect.stringContaining("round this corner") });
    expect(joints(corner, undefined, { strip: undefined })[0]!.status).toBe("none");
    expect(joints([wall("a", [0, 0], [240, 0], -24), wall("b", [240, 0], [480, 0], -36, 24)], undefined, { strip: undefined })[0]!.status).toBe("not_checked");
  });
  it("hooks a tee's bars into the strip that runs past", () => {
    const [c] = joints([wall("a", [0, 0], [480, 0], -24), wall("b", [240, 0], [240, 240], -24)], { tee: { size: "#5", count: 3, legIn: 50 } });
    // #5 hook 7.87 in; 24 - 3 - 0.5 = 20.5 in there.
    expect(c!.items.find((i) => i.key === "j:hook")!.ratio).toBeCloseTo((((60_000 * 0.8) / (55 * Math.sqrt(3000))) * 0.625 ** 1.5) / 20.5, 4);
    expect(c!.kind).toBe("tee");
  });
  it("takes bars down a step only through concrete that is there", () => {
    const run_ = (legIn: number | undefined, bars: boolean) => joints([wall("a", [0, 0], [240, 0], -24), wall("b", [240, 0], [480, 0], -36, legIn)], bars ? { step: { size: "#4", count: 3, lapIn: 20 } } : undefined).find((c) => c.kind === "in_line")!;
    expect(run_(24, false)).toMatchObject({ status: "not_checked", why: expect.stringContaining("no bars through the step") });
    expect(run_(undefined, true)).toMatchObject({ status: "over", why: expect.stringContaining("no leg of concrete") });
    const c = run_(24, true);
    expect(c.status).toBe("ok");
    // Hook 6 in of 24 - 3; its drop 1.5 + 13 x 0.5 = 8 in of 12 + 12 - 6.
    expect(c.items.find((i) => i.key === "j:hook")!.ratio).toBeCloseTo(6 / 21, 6);
    expect(c.items.find((i) => i.key === "j:drop")!.ratio).toBeCloseTo(8 / 18, 6);
    // An 8 in leg is thinner than the 12 in strips it joins.
    expect(run_(8, true).why).toContain("The leg is 8.00 in thick");
  });
  it("laps strips that carry on, runs both through a crossing, and finds the room in a pad", () => {
    const line = [wall("a", [0, 0], [240, 0], -24), wall("b", [240, 0], [480, 0], -24)];
    expect(joints(line, { inLine: { lapIn: 18 } })[0]!.items[0]!.ratio).toBeCloseTo(LAP / 18, 5);
    expect(joints(line)[0]!.status).toBe("not_checked");
    const x = [wall("a", [0, 0], [480, 0], -24), wall("b", [240, -240], [240, 240], -24)];
    expect([joints(x)[0]!.status, joints(x, { cross: "continuous" })[0]!.status]).toEqual(["not_checked", "ok"]);
    const plan = planFoundation({ walls: [wall("a", [0, 0], [240, 0], -24)], columns: [{ column: { id: "c", label: "c", at: p(240, 0), rotationDeg: 0, baseMm: 0 }, pad: { widthMm: 48 * IN, depthMm: 48 * IN, thicknessMm: 12 * IN, topMm: -24 * IN }, pedestal: { widthMm: 12 * IN, depthMm: 12 * IN } }] });
    const into = (embedIn: number) => checkJunctions(plan, foundationDesignSchema.parse({ ...base, junctions: { pad: { embedIn } } })).find((c) => c.kind === "pad")!;
    // 13.15 in develops a #4; the 48 in pad has 45.
    expect(into(14).items[0]!.ratio).toBeCloseTo(LAP / 1.3 / 14, 5);
    expect(into(100).items[0]!.ratio).toBeCloseTo(LAP / 1.3 / 45, 5);
    expect(into(10).status).toBe("over");
    expect(junctionOf([into(14), { ...into(10), between: ["a", "z"] }], "a")!.status).toBe("over");
  });
});
