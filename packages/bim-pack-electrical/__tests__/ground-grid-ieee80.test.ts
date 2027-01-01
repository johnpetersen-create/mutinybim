// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinCalcRegistry, canonicalJson, runReferenceCase } from "@permitzip/bim-calc";
import { calcSheetRowProblems, calcSheetTemplates } from "@permitzip/bim-kernel/calc-sheets";
import {
  GROUND_GRID_IEEE80_CALC_ID,
  GROUND_GRID_IEEE80_CALC_VERSION,
  GROUND_GRID_IEEE80_EXAMPLE,
  GROUND_GRID_IEEE80_REFERENCES,
  GROUND_GRID_IEEE80_SHEET,
  GROUND_GRID_IEEE80_SHEET_ID,
  computeGroundGridIeee80,
  groundGridIeee80InputSchema,
  groundGridIeee80InputsFromOptions,
  groundGridIeee80SheetOptions,
  groundGridIeee80SheetSpec,
  runGroundGridIeee80,
  type GroundGridIeee80Input,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

describe("electrical.ground_grid_ieee80 (IEEE Std 80-2013)", () => {
  it("is registered in the calc registry at v1.0.0 with 4 pinned reference cases", () => {
    const calc = registry.get(GROUND_GRID_IEEE80_CALC_ID);
    expect(calc).not.toBeNull();
    expect(calc?.info.version).toBe(GROUND_GRID_IEEE80_CALC_VERSION);
    expect(calc?.info.domain).toBe("electrical");
    expect(calc?.references).toHaveLength(4);
    expect(GROUND_GRID_IEEE80_REFERENCES).toHaveLength(4);
  });

  it.each(GROUND_GRID_IEEE80_REFERENCES.map((c) => [c.label, c] as const))(
    "pinned reference case passes through builtinCalcRegistry: %s",
    (_label, reference) => {
      const result = runReferenceCase(registry, reference);
      if (!result.ok) throw new Error(result.reason);
      expect(result.mismatches).toEqual([]);
    },
  );

  it("matches IEEE 80-2013 Annex B.1 classic 70 m x 70 m substation grid and passes when 20 perimeter 7.5 m rods are added (Annex B.2)", () => {
    const b1: GroundGridIeee80Input = {
      mark: "ANNEX-B1",
      lx_m: 70,
      ly_m: 70,
      d_m: 7,
      h_m: 0.5,
      n_rods: 0,
      lr_m: 0,
      rho_ohm_m: 400,
      rho_s_ohm_m: 2500,
      hs_m: 0.102,
      if_a: 3180,
      sf: 0.6,
      df: 1.0,
      tf_s: 0.5,
      cp: 1.0,
      body_weight: "50kg",
      conductor_material: "copper_annealed",
      d_cond_mm: 10.5,
      cond_area_mm2: 67.43,
      ta_c: 40,
    };
    const r1 = computeGroundGridIeee80(b1);
    expect(r1.cs).toBeCloseTo(0.7429, 4);
    expect(r1.etouchV).toBeCloseTo(621.04, 1);
    expect(r1.estepV).toBeCloseTo(1992.04, 1);
    expect(r1.rgOhm).toBeCloseTo(2.7757, 3);
    expect(r1.gprV).toBeCloseTo(5296.02, 0);
    expect(r1.km).toBeCloseTo(0.8818, 3);
    expect(r1.ki).toBeCloseTo(2.272, 3);
    expect(r1.emV).toBeCloseTo(992.93, 0);
    expect(r1.ks).toBeCloseTo(0.4061, 3);
    expect(r1.esV).toBeCloseTo(609.7, 0);
    expect(r1.touchOk).toBe(false);
    expect(r1.stepOk).toBe(true);
    expect(r1.conductorOk).toBe(true);
    expect(r1.status).toBe("FAIL");
    expect(r1.gprExceedsEtouch).toBe(true);
    expect(r1.advisories.some((a) => a.includes("transferred potential"))).toBe(true);

    // Adding twenty 7.5 m perimeter rods (Annex B.2) drops Kii -> 1.0, increases Lm, and lowers Em
    const b2 = computeGroundGridIeee80({ ...b1, mark: "ANNEX-B2", n_rods: 20, lr_m: 7.5, body_weight: "70kg" });
    expect(b2.kii).toBe(1);
    expect(b2.lmM).toBeCloseTo(1786.36, 1);
    expect(b2.emV).toBeLessThan(b1.if_a);
    expect(b2.emV).toBeLessThan(b2.etouchV);
    expect(b2.touchOk).toBe(true);
    expect(b2.stepOk).toBe(true);
    expect(b2.status).toBe("PASS");
  });

  it("computes decrement factor Df from X/R and frequency (50 Hz and 60 Hz) per IEEE 80 Table 10", () => {
    const base: GroundGridIeee80Input = {
      lx_m: 20,
      ly_m: 20,
      d_m: 4,
      h_m: 0.5,
      rho_ohm_m: 100,
      if_a: 2000,
      tf_s: 0.5,
      cond_area_mm2: 107.2,
    };
    const r60 = computeGroundGridIeee80({ ...base, xr_ratio: 20, freq_hz: 60 });
    expect(r60.dfSource).toBe("xr_ratio");
    expect(r60.df).toBeCloseTo(1.0517, 4);

    const r50 = computeGroundGridIeee80({ ...base, xr_ratio: 20, freq_hz: 50 });
    expect(r50.df).toBeGreaterThan(r60.df);
    expect(r50.df).toBeCloseTo(1.0618, 4);

    const rZero = computeGroundGridIeee80({ ...base, xr_ratio: 0 });
    expect(rZero.df).toBe(1.0);

    const rDefault = computeGroundGridIeee80(base);
    expect(rDefault.dfSource).toBe("default");
    expect(rDefault.df).toBe(1.0);
  });

  it("handles surface layer hs = 0 safely (Cs = 1.0 and native soil resistivity governs)", () => {
    const r = computeGroundGridIeee80({
      lx_m: 20,
      ly_m: 20,
      d_m: 4,
      h_m: 0.5,
      rho_ohm_m: 200,
      rho_s_ohm_m: 3000,
      hs_m: 0,
      if_a: 1500,
      tf_s: 0.5,
      cond_area_mm2: 107.2,
    });
    expect(r.cs).toBe(1.0);
    expect(r.effectiveSurfaceRhoOhmM).toBe(200);
    expect(r.etouchV).toBeCloseTo(((1000 + 1.5 * 200) * 0.116) / Math.sqrt(0.5), 2);
    expect(r.advisories.some((a) => a.includes("hs_m = 0"))).toBe(true);
  });

  it("supports deriving cond_area_mm2 from d_cond_mm and vice versa across all three Table 1 materials", () => {
    const base: GroundGridIeee80Input = {
      lx_m: 25,
      ly_m: 25,
      d_m: 5,
      h_m: 0.5,
      rho_ohm_m: 100,
      if_a: 10000,
      tf_s: 1.0,
      d_cond_mm: 10,
    };
    const cu = computeGroundGridIeee80({ ...base, conductor_material: "copper_annealed" });
    const ccs40 = computeGroundGridIeee80({ ...base, conductor_material: "copper_clad_steel_40" });
    const ccs30 = computeGroundGridIeee80({ ...base, conductor_material: "copper_clad_steel_30" });

    expect(cu.condAreaMm2).toBeCloseTo(Math.PI * 25, 4);
    expect(cu.amm2Min).toBeCloseTo(35.48, 1);
    expect(ccs40.amm2Min).toBeCloseTo(52.97, 1);
    expect(ccs30.amm2Min).toBeCloseTo(61.13, 1);
    expect(ccs30.amm2Min).toBeGreaterThan(ccs40.amm2Min);
    expect(ccs40.amm2Min).toBeGreaterThan(cu.amm2Min);
  });

  it("emits Rg > 5 ohm advisory and n > 25 advisory when exceeded", () => {
    const highRg = computeGroundGridIeee80({
      lx_m: 10,
      ly_m: 10,
      d_m: 5,
      h_m: 0.5,
      rho_ohm_m: 500,
      if_a: 500,
      tf_s: 0.5,
      cond_area_mm2: 67.43,
    });
    expect(highRg.rgExceeds5Ohm).toBe(true);
    expect(highRg.advisories.some((a) => a.includes("5.0 ohm"))).toBe(true);

    const fineMesh = computeGroundGridIeee80({
      lx_m: 60,
      ly_m: 60,
      d_m: 2,
      h_m: 0.5,
      rho_ohm_m: 100,
      if_a: 1000,
      tf_s: 0.5,
      cond_area_mm2: 67.43,
    });
    expect(fineMesh.nEffective).toBeGreaterThan(25);
    expect(fineMesh.advisories.some((a) => a.includes("exceeds 25"))).toBe(true);
  });

  it("refuses out-of-range and inconsistent inputs clearly", () => {
    const valid = GROUND_GRID_IEEE80_EXAMPLE;
    expect(groundGridIeee80InputSchema.safeParse({ ...valid, h_m: 0.2 }).success).toBe(false);
    expect(groundGridIeee80InputSchema.safeParse({ ...valid, h_m: 3.0 }).success).toBe(false);
    expect(groundGridIeee80InputSchema.safeParse({ ...valid, df: 1.05, xr_ratio: 15 }).success).toBe(false);
    expect(groundGridIeee80InputSchema.safeParse({ ...valid, n_rods: 4, lr_m: 0 }).success).toBe(false);
    expect(groundGridIeee80InputSchema.safeParse({ ...valid, n_rods: 0, lr_m: 3 }).success).toBe(false);
    expect(groundGridIeee80InputSchema.safeParse({ ...valid, d_m: 20 }).success).toBe(false);
    const { cond_area_mm2: _a, d_cond_mm: _d, ...noCond } = valid;
    expect(groundGridIeee80InputSchema.safeParse(noCond).success).toBe(false);
    expect(groundGridIeee80InputSchema.safeParse({ ...valid, bogus_key: 1 }).success).toBe(false);
  });

  it("is deterministic across key order and produces identical runKey and canonicalJson", () => {
    const a = registry.run({ calc: GROUND_GRID_IEEE80_CALC_ID, inputs: GROUND_GRID_IEEE80_EXAMPLE });
    const b = registry.run({
      calc: GROUND_GRID_IEEE80_CALC_ID,
      inputs: Object.fromEntries(Object.entries(GROUND_GRID_IEEE80_EXAMPLE).reverse()),
    });
    if (!a.ok || !b.ok) throw new Error("calc run failed");
    expect(a.run.runKey).toBe(b.run.runKey);
    expect(canonicalJson(a.run)).toBe(canonicalJson(b.run));
    expect(a.run.issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("registers the live sheet block template and round-trips options cleanly", () => {
    expect(calcSheetRowProblems([GROUND_GRID_IEEE80_SHEET])).toEqual([]);
    const found = calcSheetTemplates().find((t) => t.id === GROUND_GRID_IEEE80_SHEET_ID);
    expect(found).toMatchObject({ id: GROUND_GRID_IEEE80_CALC_ID, discipline: "electrical" });

    const built = groundGridIeee80SheetOptions(GROUND_GRID_IEEE80_EXAMPLE);
    expect("options" in built).toBe(true);
    if (!("options" in built)) throw new Error(built.refused);

    const parsed = groundGridIeee80InputsFromOptions(built.options);
    expect("inputs" in parsed).toBe(true);

    const spec = groundGridIeee80SheetSpec({ options: built.options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.template).toBe(GROUND_GRID_IEEE80_SHEET_ID);
    expect(spec.title).toContain("IEEE Std 80-2013");
    expect(spec.sections?.length).toBe(3);
    expect(spec.result.label).toContain("PASS");
    // No raw pipe delimiters inside table cells
    for (const sec of spec.sections ?? []) {
      for (const row of sec.rows) {
        for (const cell of row) expect(cell).not.toContain("|");
      }
    }

    // Refuses unknown option keys
    const bad = groundGridIeee80SheetSpec({
      options: { ...built.options, unknown_flag: 1 },
    });
    expect("refused" in bad && bad.refused).toContain("unknown_flag");

    // Matches direct calc output
    const direct = runGroundGridIeee80(GROUND_GRID_IEEE80_EXAMPLE);
    const sheetRg = spec.inputs.find((inp) => inp.key === "rg")?.bind;
    expect(sheetRg && sheetRg.from === "typed" ? sheetRg.value : null).toBeCloseTo(direct.detail.rgOhm, 4);
  });
});
