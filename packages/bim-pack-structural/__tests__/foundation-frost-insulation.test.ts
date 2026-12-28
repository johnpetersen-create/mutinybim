/**
 * @jest-environment node
 *
 * A frost-protected shallow foundation, IRC 2021 R403.3, item by item, and a
 * braced wall line on a stepped foundation. Every value is synthetic.
 */
import { checkFrostInsulation, checkSteppedLine, foundationTopNeededMm, frostInsulationSchema, type SteppedLineInput } from "../src/foundation-depth";
import type { z } from "zod";

type Input = z.input<typeof frostInsulationSchema>;
const FULL = {
  design: "irc" as const, airFreezingIndex: { value: 2500, source: "synthetic" }, heated: { monthlyMeanF: 64, source: "synthetic" }, unheatedSpaces: { any: false, source: "synthetic" },
  required: { verticalR: 6, wallR: 2, cornerR: 5, aIn: 12, bIn: 24, cIn: 40, depthIn: 16, source: "synthetic" },
  provided: { verticalR: 6, wallR: 2, cornerR: 5, aIn: 12, bIn: 24, cIn: 40, material: "EPS" as const, standard: "ASTM C578 Type IX", longTermR: true, source: "synthetic" },
  cover: { belowGradeIn: 12 }, drainage: { gradeFallsAway: true, groupISoil: false, gravelDrained: true, source: "synthetic" }, termites: { veryHeavy: false, source: "synthetic" },
};
const check = (over: Partial<Input>) => checkFrostInsulation(frostInsulationSchema.parse({ ...FULL, ...over }));
const item = (over: Partial<Input>, key: string) => check(over).items.find((i) => i.key === key)?.status;

describe("frost insulation, IRC 2021 R403.3", () => {
  it("is met with everything stated and nothing short", () => {
    expect(check({})).toMatchObject({ status: "met", depthIn: 16 });
  });
  it("isn't met with any one thing missing", () => {
    for (const k of ["airFreezingIndex", "heated", "unheatedSpaces", "required", "provided", "cover", "drainage", "termites"] as const) expect(check({ [k]: undefined }).status).toBe("not_checked");
    expect(checkFrostInsulation(undefined).status).toBe("not_checked");
    expect(check({ provided: { ...FULL.provided, longTermR: false } }).status).toBe("not_checked");
  });
  it("falls short in each amount on its own", () => {
    for (const k of ["verticalR", "wallR", "cornerR", "aIn", "bIn", "cIn"] as const) {
      const less = { provided: { ...FULL.provided, [k]: FULL.provided[k] - 0.1 } };
      expect(item(less, k)).toBe("short");
      expect(check(less).status).toBe("short");
    }
  });
  it("wants a building held at 64 F, with no unheated space on it", () => {
    expect(item({ heated: { monthlyMeanF: 63.9, source: "synthetic" } }, "heated")).toBe("short");
    expect(item({ unheatedSpaces: { any: true, source: "a garage" } }, "unheated")).toBe("short");
  });
  it("wants polystyrene to ASTM C578", () => {
    expect(item({ provided: { ...FULL.provided, material: "other" } }, "material")).toBe("short");
    expect(item({ provided: { ...FULL.provided, standard: "ASTM C1289" } }, "material")).toBe("short");
  });
  it("wants cover over foam under 12 in down or over 24 in out", () => {
    expect(item({ cover: { belowGradeIn: 11.9 } }, "cover")).toBe("short");
    expect(item({ cover: { belowGradeIn: 11.9, protectedBy: "a concrete walk" } }, "cover")).toBe("met");
    expect(item({ provided: { ...FULL.provided, bIn: 24.1 } }, "cover")).toBe("short");
  });
  it("wants the ground drained and termites answered", () => {
    expect(item({ drainage: { gradeFallsAway: false, groupISoil: true, source: "synthetic" } }, "drainage")).toBe("short");
    expect(item({ drainage: { gradeFallsAway: true, groupISoil: false, source: "synthetic" } }, "drainage")).toBe("short");
    expect(item({ termites: { veryHeavy: true, source: "synthetic" } }, "termites")).toBe("short");
  });
  it("refuses ASCE 32 and unreal numbers", () => {
    expect(check({ design: "asce32" }).status).toBe("not_checked");
    for (const v of [-1, NaN, Infinity]) expect(frostInsulationSchema.safeParse({ ...FULL, required: { ...FULL.required, verticalR: v } }).success).toBe(false);
  });
});

describe("a stepped foundation, IRC 2021 R602.11.2", () => {
  const FT = 304.8, say = (mm: number) => `${(mm / FT).toFixed(2)} ft`;
  const LINE: SteppedLineInput = { leastHeightMm: FT, mostHeightMm: 5.5 * FT, seismicApplies: true, sillLengthMm: 8 * FT, boltsFromStepMm: [2 * FT, 7 * FT], lapFt: 4, crippleBracing: "synthetic" };
  const at = (over: Partial<SteppedLineInput>) => checkSteppedLine({ ...LINE, ...over }, say).status;
  it("holds each limit at its edge", () => {
    expect(at({})).toBe("met");
    expect(at({ mostHeightMm: 5 * FT })).toBe("not_applicable");
    expect(at({ mostHeightMm: 5.01 * FT })).toBe("met");
    expect(at({ sillLengthMm: 7.9 * FT })).toBe("short");
    expect(at({ lapFt: 3.9 })).toBe("short");
    expect(at({ boltsFromStepMm: [0.9 * FT, 3.1 * FT] })).toBe("short");
    expect(at({ boltsFromStepMm: [FT] })).toBe("met");
    expect(at({ boltsFromStepMm: [3 * FT] })).toBe("met");
  });
  it("never supposes what isn't stated", () => {
    expect(at({ seismicApplies: null })).toBe("not_checked");
    expect(at({ boltsFromStepMm: null })).toBe("not_checked");
    expect(at({ lapFt: undefined })).toBe("not_checked");
    expect(at({ crippleBracing: undefined })).toBe("not_checked");
    expect(at({ seismicApplies: false })).toBe("not_applicable");
  });
});

it("a foundation 50 ft from the gutter stands 12 in and 2 percent of 50 ft over it", () => {
  // 12 + 0.02 x 600 = 24 in.
  expect(foundationTopNeededMm(1000, 50 * 304.8)).toBeCloseTo(1000 + 24 * 25.4, 6);
});
