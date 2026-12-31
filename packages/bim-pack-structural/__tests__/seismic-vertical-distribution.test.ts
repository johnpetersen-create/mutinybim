// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * `struct.asce7_seismic_vertical_distribution` (#2318) through the real
 * registry (`runPackCalc`) with the first-party set in force, plus its live
 * calculation sheet block (`CALC_SHEET_POINT`).
 *
 * Covers ASCE 7-22 §12.8.3 (exponent k across all three period regimes, C_vx,
 * F_x), §12.8.4 (cumulative story shear V_x), §12.8.5 (story & base overturning
 * moments M_x, M_base) and optional §12.10.1.1 diaphragm design forces F_px
 * (lower bound, interior, upper bound, explicit w_px, and omitted "Not checked"
 * null behavior).
 */
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PackSet, installedFirstPartyPacks, runPackCalc } from "@permitzip/bim-pack";
import {
  ASCE7_22_VERTICAL_EQ,
  SEISMIC_VERTICAL_DISTRIBUTION_CALC,
  SEISMIC_VERTICAL_DISTRIBUTION_REFERENCES,
  SEISMIC_VERTICAL_INPUTS_NOTE,
  seismicVerticalDistributionSheetOptions,
  seismicVerticalDistributionSheetSpec,
} from "../src";

const SET = PackSet.create([...installedFirstPartyPacks()]);
const SRC = "synthetic structural test basis";
const s = (value: number) => ({ value, source: SRC });

type Run = Extract<ReturnType<typeof runPackCalc>, { ok: true }>["run"];
function run(calc: string, inputs: unknown): Run {
  const r = runPackCalc(SET, { calc, inputs });
  if (!r.ok) throw new Error(r.reason);
  return r.run;
}
function refused(calc: string, inputs: unknown): string {
  const r = runPackCalc(SET, { calc, inputs });
  if (r.ok) throw new Error(`${calc} ran on inputs it should refuse`);
  return r.reason;
}
const value = (r: Run, key: string) => r.values.find((v) => v.key === key)?.value;
const unit = (r: Run, key: string) => r.values.find((v) => v.key === key)?.unit;

describe("struct.asce7_seismic_vertical_distribution (ASCE 7-22 §12.8.3, §12.8.4, §12.8.5, §12.10.1.1)", () => {
  const SHORT_PERIOD = {
    base_shear_kip: s(120),
    period_s: s(0.4),
    sds_g: s(1.0),
    ie: s(1.0),
    levels: [
      { name: "Level 2", height_ft: 12, weight_kip: s(400) },
      { name: "Level 3", height_ft: 24, weight_kip: s(400) },
      { name: "Roof", height_ft: 36, weight_kip: s(200) },
    ],
  };

  it("short period (T <= 0.5 s => k = 1.0) with diaphragm F_px lower bound: hand check", () => {
    const r = run("struct.asce7_seismic_vertical_distribution", SHORT_PERIOD);
    expect([value(r, "k"), unit(r, "k")]).toEqual([1, "ratio"]);
    expect([value(r, "total_weight"), unit(r, "total_weight")]).toEqual([1000, "kip"]);
    expect([value(r, "base_shear"), unit(r, "base_shear")]).toEqual([120, "kip"]);
    expect(value(r, "level_1_cvx")).toBeCloseTo(2 / 9, 5);
    expect(value(r, "level_2_cvx")).toBeCloseTo(4 / 9, 5);
    expect(value(r, "level_3_cvx")).toBeCloseTo(1 / 3, 5);
    expect(value(r, "level_1_fx")).toBeCloseTo(26.67, 2);
    expect(value(r, "level_2_fx")).toBeCloseTo(53.33, 2);
    expect(value(r, "level_3_fx")).toBe(40);
    expect(value(r, "level_1_vx")).toBe(120);
    expect(value(r, "level_2_vx")).toBeCloseTo(93.33, 2);
    expect(value(r, "level_3_vx")).toBe(40);
    expect([value(r, "level_1_mx"), unit(r, "level_1_mx")]).toEqual([1600, "kip.ft"]);
    expect(value(r, "level_2_mx")).toBe(480);
    expect(value(r, "level_3_mx")).toBe(0);
    expect([value(r, "base_overturning_moment"), unit(r, "base_overturning_moment")]).toEqual([3040, "kip.ft"]);
    expect([value(r, "effective_height"), unit(r, "effective_height")]).toEqual([25.33, "ft"]);
    // Diaphragm F_px: Level 2 & 3 governed by lower bound 0.2*1.0*1.0*400 = 80 kip; Roof raw = 40 kip.
    expect([value(r, "level_1_f_px_kip"), unit(r, "level_1_f_px_kip")]).toEqual([80, "kip"]);
    expect(value(r, "level_2_f_px_kip")).toBe(80);
    expect(value(r, "level_3_f_px_kip")).toBe(40);
    expect([value(r, "f_px_kip"), unit(r, "f_px_kip")]).toEqual([80, "kip"]);
    expect(r.citations.some((c) => c.detail === "V = 120" && c.clause === SRC)).toBe(true);
    expect(r.issues.some((i) => i.severity === "info" && i.message === SEISMIC_VERTICAL_INPUTS_NOTE)).toBe(true);
    expect(r.issues.filter((i) => i.severity === "warning")).toEqual([]);
    expect(JSON.stringify(r).toLowerCase()).not.toContain("licensed");
  });

  it("intermediate period (T = 1.50 s => k = 1.5) with interior and upper-bound diaphragm F_px: hand check", () => {
    const r = run("struct.asce7_seismic_vertical_distribution", {
      base_shear_kip: s(396),
      period_s: s(1.5),
      sds_g: s(0.8),
      ie: s(1.0),
      levels: [
        { name: "Level 2", height_ft: 16, weight_kip: s(500) },
        { name: "Level 3", height_ft: 36, weight_kip: s(500) },
        { name: "Roof", height_ft: 64, weight_kip: s(500) },
      ],
    });
    expect(value(r, "k")).toBe(1.5);
    expect([value(r, "level_1_fx"), value(r, "level_2_fx"), value(r, "level_3_fx")]).toEqual([32, 108, 256]);
    expect([value(r, "level_1_vx"), value(r, "level_2_vx"), value(r, "level_3_vx")]).toEqual([396, 364, 256]);
    expect([value(r, "level_1_mx"), value(r, "level_2_mx"), value(r, "level_3_mx")]).toEqual([14448, 7168, 0]);
    expect(value(r, "base_overturning_moment")).toBe(20784);
    expect(value(r, "level_1_f_px_kip")).toBe(132);
    expect(value(r, "level_2_f_px_kip")).toBe(160);
    expect(value(r, "level_3_f_px_kip")).toBe(160);
    expect(value(r, "f_px_kip")).toBe(160);
  });

  it("long period (T >= 2.5 s => k = 2.0) and omitted sds_g/ie returns null f_px_kip with 'Not checked' warning", () => {
    const r = run("struct.asce7_seismic_vertical_distribution", {
      base_shear_kip: s(300),
      period_s: s(3.0),
      levels: [
        { name: "Roof", height_ft: 40, weight_kip: s(1000) },
        { name: "Level 4", height_ft: 30, weight_kip: s(1000) },
        { name: "Level 3", height_ft: 20, weight_kip: s(1000) },
        { name: "Level 2", height_ft: 10, weight_kip: s(1000) },
      ],
    });
    // Out-of-order input levels are sorted ascending by height_ft (Level 2 = level_1 .. Roof = level_4).
    expect(value(r, "k")).toBe(2);
    expect([value(r, "level_1_fx"), value(r, "level_2_fx"), value(r, "level_3_fx"), value(r, "level_4_fx")]).toEqual([10, 40, 90, 160]);
    expect([value(r, "level_1_vx"), value(r, "level_2_vx"), value(r, "level_3_vx"), value(r, "level_4_vx")]).toEqual([300, 290, 250, 160]);
    expect([value(r, "level_1_mx"), value(r, "level_2_mx"), value(r, "level_3_mx"), value(r, "level_4_mx")]).toEqual([7000, 4100, 1600, 0]);
    expect(value(r, "base_overturning_moment")).toBe(10000);
    expect(value(r, "f_px_kip")).toBeNull();
    expect(unit(r, "f_px_kip")).toBeNull();
    expect(value(r, "level_1_f_px_kip")).toBeNull();
    expect(value(r, "level_4_f_px_kip")).toBeNull();
    expect(r.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked: SDS and Ie were not given"))).toBe(true);
  });

  it("handles boundary periods (T = 0.5 s and T = 2.5 s), single-story buildings and explicit w_px_kip", () => {
    const t05 = run("struct.asce7_seismic_vertical_distribution", {
      base_shear_kip: s(50),
      period_s: s(0.5),
      sds_g: s(0.5),
      ie: s(1.0),
      levels: [{ name: "Roof", height_ft: 14, weight_kip: s(300), w_px_kip: s(250) }],
    });
    expect(value(t05, "k")).toBe(1);
    expect(value(t05, "level_1_cvx")).toBe(1);
    expect(value(t05, "level_1_fx")).toBe(50);
    expect(value(t05, "level_1_vx")).toBe(50);
    expect(value(t05, "level_1_mx")).toBe(0);
    expect(value(t05, "base_overturning_moment")).toBe(700);
    // F_px raw = (50 / 300) * 250 = 41.67 kip in [0.2*0.5*1*250 = 25, 0.4*0.5*1*250 = 50] => 41.67 kip.
    expect(value(t05, "level_1_f_px_kip")).toBeCloseTo(41.67, 2);
    expect(value(t05, "f_px_kip")).toBeCloseTo(41.67, 2);

    const t25 = run("struct.asce7_seismic_vertical_distribution", {
      base_shear_kip: s(50),
      period_s: s(2.5),
      levels: [{ name: "Roof", height_ft: 14, weight_kip: s(300) }],
    });
    expect(value(t25, "k")).toBe(2);
  });

  it("cites ASCE 7-22 equation numbers from one table", () => {
    expect(ASCE7_22_VERTICAL_EQ).toEqual({
      fx: "12.8-11",
      cvx: "12.8-12",
      vx: "12.8-13",
      fpx: "12.10-1",
      fpxMin: "12.10-2",
      fpxMax: "12.10-3",
    });
    const r = run("struct.asce7_seismic_vertical_distribution", SHORT_PERIOD);
    const clauses = r.values.flatMap((v) => v.cite.map((c) => c.clause));
    expect(clauses).toContain("§12.8.3, Eq. 12.8-11");
    expect(clauses).toContain("§12.8.3, Eq. 12.8-12");
    expect(clauses).toContain("§12.8.4, Eq. 12.8-13");
    expect(clauses).toContain("§12.8.5");
    expect(clauses).toContain("§12.10.1.1, Eq. 12.10-1");
    expect(clauses).toContain("§12.10.1.1, Eq. 12.10-2");
  });

  it("refuses bare unsourced inputs, half-supplied sds_g/ie, duplicate heights/names, non-positive height/weight and empty levels", () => {
    expect(refused("struct.asce7_seismic_vertical_distribution", { ...SHORT_PERIOD, base_shear_kip: 120 })).toContain("base_shear_kip");
    expect(refused("struct.asce7_seismic_vertical_distribution", { ...SHORT_PERIOD, period_s: { value: 0.4, source: "" } })).toContain("Say where this value came from");
    const { ie: _noIe, ...onlySds } = SHORT_PERIOD;
    expect(refused("struct.asce7_seismic_vertical_distribution", onlySds)).toContain("requires both sds_g and ie");
    const { sds_g: _noSds, ...onlyIe } = SHORT_PERIOD;
    expect(refused("struct.asce7_seismic_vertical_distribution", onlyIe)).toContain("requires both sds_g and ie");
    expect(
      refused("struct.asce7_seismic_vertical_distribution", {
        ...SHORT_PERIOD,
        levels: [
          { name: "Level 2", height_ft: 12, weight_kip: s(400) },
          { name: "Level 3", height_ft: 12, weight_kip: s(400) },
        ],
      }),
    ).toContain("Duplicate height");
    expect(
      refused("struct.asce7_seismic_vertical_distribution", {
        ...SHORT_PERIOD,
        levels: [
          { name: "Level 2", height_ft: 12, weight_kip: s(400) },
          { name: "level 2", height_ft: 24, weight_kip: s(400) },
        ],
      }),
    ).toContain("Duplicate level name");
    expect(refused("struct.asce7_seismic_vertical_distribution", { ...SHORT_PERIOD, levels: [] })).toContain("levels");
    expect(
      refused("struct.asce7_seismic_vertical_distribution", {
        ...SHORT_PERIOD,
        levels: [{ name: "Base", height_ft: 0, weight_kip: s(400) }],
      }),
    ).toContain("height_ft");
  });
});

describe("reference cases are pinned to the calc version and pass against the real registry", () => {
  it("runs all hand-worked reference cases within tolerance", () => {
    expect(SEISMIC_VERTICAL_DISTRIBUTION_CALC.references).toEqual(SEISMIC_VERTICAL_DISTRIBUTION_REFERENCES);
    expect(SEISMIC_VERTICAL_DISTRIBUTION_REFERENCES.length).toBeGreaterThanOrEqual(3);
    for (const ref of SEISMIC_VERTICAL_DISTRIBUTION_REFERENCES) {
      expect(ref.version).toBe(SEISMIC_VERTICAL_DISTRIBUTION_CALC.info.version);
      expect(ref.source.kind).toBe("hand");
      const r = run(ref.calc, ref.inputs);
      for (const [k, exp] of Object.entries(ref.expect)) {
        const actual = value(r, k);
        if (typeof exp.value === "number") {
          expect(typeof actual).toBe("number");
          const tol = "tol" in exp && exp.tol !== undefined ? exp.tol : 1e-6;
          expect(Math.abs(Number(actual) - exp.value)).toBeLessThanOrEqual(tol);
        } else {
          expect(actual).toBe(exp.value);
        }
        if (exp.unit !== undefined) expect(unit(r, k)).toBe(exp.unit);
      }
    }
  });
});

describe("the live calculation sheet block agrees with ctx.calc and refuses bad options", () => {
  const ctx = { tables: { table: () => null }, limits: {} };
  const INPUTS = {
    base_shear_kip: s(396),
    period_s: s(1.5),
    sds_g: s(0.8),
    ie: s(1.0),
    levels: [
      { name: "Level 2", height_ft: 16, weight_kip: s(500) },
      { name: "Level 3", height_ft: 36, weight_kip: s(500) },
      { name: "Roof", height_ft: 64, weight_kip: s(500) },
    ],
  };

  it("evaluates M_base, h_eff, vertical distribution and diaphragm F_px tables matching ctx.calc", () => {
    const opts = seismicVerticalDistributionSheetOptions(INPUTS, "3-Story Frame");
    const spec = seismicVerticalDistributionSheetSpec({ options: opts });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.title).toBe("Seismic vertical force distribution (ASCE 7-22 12.8.3) — 3-Story Frame");
    const ev = evaluateCalcSheet({ elements: {} }, spec, ctx);
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.base_overturning_moment).toBeCloseTo(20784, 2);
    expect(ev.values.effective_height).toBeCloseTo(20784 / 396, 4);
    const rendered = renderCalcSheet(spec, ev).text;
    expect(rendered).toContain("SEISMIC VERTICAL FORCE DISTRIBUTION (ASCE 7-22 12.8.3) — 3-STORY FRAME");
    expect(rendered).toContain("20,784");
    expect(rendered).toContain("Diaphragm design forces F_px (12.10.1.1)");
    expect(rendered).toContain("Eq. 12.8-11 and 12.8-12");
    expect(rendered).toContain("Eq. 12.10-1 to 12.10-3");
    expect(rendered).toContain(SRC);
    expect(rendered).toContain("w_px = w_x");
    expect(rendered).toContain("12.10.3");
    expect(rendered).toContain("12.10.4");
    expect(rendered).toContain("transfer forces");
  });

  it("omits the assumed weight note when every diaphragm weight is supplied", () => {
    const input = { ...INPUTS, levels: INPUTS.levels.map((level) => ({ ...level, w_px_kip: s(400) })) };
    const spec = seismicVerticalDistributionSheetSpec({ options: seismicVerticalDistributionSheetOptions(input) });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.citations.some((c) => c.note?.includes("w_px = w_x"))).toBe(false);
    expect(spec.citations.some((c) => c.note?.includes("transfer forces"))).toBe(true);
  });

  it("handles chunked levels_json_0..N for taller buildings and notes unchecked F_px when sds_g/ie are omitted", () => {
    const tall = {
      base_shear_kip: s(300),
      period_s: s(3.0),
      levels: Array.from({ length: 8 }, (_, idx) => ({
        name: idx === 7 ? "Roof" : `Level ${idx + 2}`,
        height_ft: (idx + 1) * 12,
        weight_kip: { value: 500, source: "Synthetic gravity takeoff for 8-story vertical distribution check" },
      })),
    };
    const opts = seismicVerticalDistributionSheetOptions(tall, "8-Story Tower");
    expect(opts.levels_json).toBeUndefined();
    expect(opts.levels_json_0).toBeDefined();
    expect(opts.levels_json_1).toBeDefined();
    const spec = seismicVerticalDistributionSheetSpec({ options: opts });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.sections).toHaveLength(1);
    expect(spec.citations.some((c) => c.note?.includes("Not checked: sds_g and ie were not given"))).toBe(true);
    const ev = evaluateCalcSheet({ elements: {} }, spec, ctx);
    if ("refused" in ev) throw new Error(ev.refused);
    const direct = run("struct.asce7_seismic_vertical_distribution", tall);
    expect(ev.values.base_overturning_moment).toBeCloseTo(Number(value(direct, "base_overturning_moment")), 1);
  });

  it("refuses unknown options, missing levels_json, conflicting chunked+plain JSON, invalid JSON and missing sources", () => {
    const opts = seismicVerticalDistributionSheetOptions(INPUTS);
    expect(seismicVerticalDistributionSheetSpec({ options: { ...opts, bogus: 1 } })).toEqual({ refused: expect.stringContaining("doesn't take bogus") });
    expect(seismicVerticalDistributionSheetSpec({ options: { base_shear_kip: 100, base_shear_kip_source: SRC } })).toEqual({ refused: expect.stringContaining("requires levels_json") });
    expect(seismicVerticalDistributionSheetSpec({ options: { ...opts, levels_json: "[]", levels_json_0: "[]" } })).toEqual({ refused: expect.stringContaining("not both") });
    expect(seismicVerticalDistributionSheetSpec({ options: { ...opts, levels_json: "{bad" } })).toEqual({ refused: expect.stringContaining("valid JSON") });
    const { base_shear_kip_source: _drop, ...noSource } = opts;
    expect(seismicVerticalDistributionSheetSpec({ options: noSource })).toEqual({ refused: expect.stringContaining("base_shear_kip.source") });
  });
});
