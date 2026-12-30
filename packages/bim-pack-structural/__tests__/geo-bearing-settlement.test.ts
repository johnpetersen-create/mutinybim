/**
 * @jest-environment node
 *
 * Geotechnical shallow-foundation calculations (#2318) through the real
 * registry (`runPackCalc`) with the first-party set in force, plus their live
 * calculation sheet blocks (`CALC_SHEET_POINT`).
 *
 * Every case is worked by hand in its comment; all inputs are synthetic.
 * Every soil parameter and factor of safety requires `{ value, source }`;
 * missing required parameters or sources are refused; omitted optional demand
 * or allowable limits return `null` with a "Not checked" warning, never zero.
 */
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PackSet, installedFirstPartyPacks, runPackCalc } from "@permitzip/bim-pack";
import {
  GEO_BEARING_CAPACITY_CALC,
  GEO_BEARING_CAPACITY_INPUTS_NOTE,
  GEO_BEARING_CAPACITY_REFERENCES,
  GEO_CONSOLIDATION_SETTLEMENT_CALC,
  GEO_CONSOLIDATION_SETTLEMENT_INPUTS_NOTE,
  GEO_CONSOLIDATION_SETTLEMENT_REFERENCES,
  GEO_IMMEDIATE_SETTLEMENT_CALC,
  GEO_IMMEDIATE_SETTLEMENT_INPUTS_NOTE,
  GEO_IMMEDIATE_SETTLEMENT_REFERENCES,
  geoBearingCapacitySheetSpec,
  geoConsolidationSettlementSheetOptions,
  geoConsolidationSettlementSheetSpec,
  geoImmediateSettlementSheetSpec,
} from "../src";

const SET = PackSet.create([...installedFirstPartyPacks()]);
const SRC = "synthetic geotechnical report";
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

describe("struct.geo_bearing_capacity_general", () => {
  const SAND_BASE = {
    b_ft: 6,
    l_ft: 10,
    df_ft: 3,
    c_psf: s(0),
    phi_deg: s(30),
    gamma_above_pcf: s(120),
    gamma_below_pcf: s(120),
    zw_ft: s(6),
    fs: s(3),
    q_applied_psf: 3500,
    method: "vesic" as const,
  };

  it("undrained clay (phi = 0, Vesic): hand check", () => {
    // B=L=6 ft, Df=3 ft, c=1000 psf, phi=0, gamma=115 pcf, FS=3, q_applied=2000 psf.
    // Nc = 2+pi = 5.1416, Nq = 1, Ngamma = 0; sc = 1 + 1/5.1416 = 1.1945, dc = 1.2.
    // q = 345 psf; q_ult = 1000*5.141593*1.194492*1.2 + 345 = 7714.91 psf.
    // q_allow = 2571.64 psf; q_net_allow = 2456.64 psf; utilization = 0.7777.
    const r = run("struct.geo_bearing_capacity_general", {
      b_ft: 6,
      l_ft: 6,
      df_ft: 3,
      c_psf: s(1000),
      phi_deg: s(0),
      gamma_above_pcf: s(115),
      gamma_below_pcf: s(115),
      fs: s(3),
      q_applied_psf: 2000,
      method: "vesic",
    });
    expect(value(r, "nc")).toBeCloseTo(5.1416, 4);
    expect(value(r, "nq")).toBe(1);
    expect(value(r, "ngamma")).toBe(0);
    expect(value(r, "q_overburden")).toBe(345);
    expect([value(r, "q_ult"), unit(r, "q_ult")]).toEqual([7714.91, "psf"]);
    expect([value(r, "q_allow"), unit(r, "q_allow")]).toEqual([2571.64, "psf"]);
    expect([value(r, "q_net_allow"), unit(r, "q_net_allow")]).toEqual([2456.64, "psf"]);
    expect(value(r, "utilization")).toBeCloseTo(0.7777, 4);
    expect(r.citations.some((c) => c.detail === "c = 1000" && c.clause === SRC)).toBe(true);
    expect(r.issues.some((i) => i.severity === "info" && i.message === GEO_BEARING_CAPACITY_INPUTS_NOTE)).toBe(true);
    // zw_ft omitted -> transparent "Not checked" warning for water table.
    expect(r.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked: Groundwater depth"))).toBe(true);
    expect(JSON.stringify(r).toLowerCase()).not.toContain("licensed");
  });

  it("uses total overburden for undrained clay below the water table and preserves the limit of Nc near zero", () => {
    const clay = { ...SAND_BASE, l_ft: 6, c_psf: s(1000), phi_deg: s(0), gamma_above_pcf: s(115), gamma_below_pcf: s(115), zw_ft: s(0) };
    const r = run("struct.geo_bearing_capacity_general", clay);
    expect(value(r, "q_overburden")).toBe(345);
    expect(value(r, "q_ult")).toBe(7714.91);
    expect(value(run("struct.geo_bearing_capacity_general", { ...clay, phi_deg: s(1e-15) }), "nc")).toBeCloseTo(Math.PI + 2, 4);
  });

  it("sand (phi = 30 deg, Vesic) with water table within B below footing base: hand check", () => {
    // zw = 6 ft => d = 3 ft, d/B = 0.5 => gamma_eff = 120 - 62.4*0.5 = 88.8 pcf.
    // q_ult = 10206.5354 + 4535.6970 = 14742.23 psf; q_allow = 4914.08 psf; q_net_allow = 4794.08 psf.
    const r = run("struct.geo_bearing_capacity_general", SAND_BASE);
    expect(value(r, "nq")).toBeCloseTo(18.4011, 4);
    expect(value(r, "ngamma")).toBeCloseTo(22.4025, 4);
    expect([value(r, "gamma_eff"), unit(r, "gamma_eff")]).toEqual([88.8, "lb/ft3"]);
    expect(value(r, "q_ult")).toBeCloseTo(14742.23, 1);
    expect(value(r, "q_allow")).toBeCloseTo(4914.08, 1);
    expect(value(r, "q_net_allow")).toBeCloseTo(4794.08, 1);
    expect(value(r, "utilization")).toBeCloseTo(0.7122, 4);
    expect(r.issues.filter((i) => i.severity === "warning")).toEqual([]);
  });

  it("water table above footing base (Case 1) reduces both q and gamma_eff, and deep water table (Case 3) applies no reduction", () => {
    // Case 1: zw = 1 ft < Df = 3 ft => q = 120*3 - 62.4*(3-1) = 235.2 psf; gamma_eff = 120 - 62.4 = 57.6 pcf.
    const shallow = run("struct.geo_bearing_capacity_general", { ...SAND_BASE, zw_ft: s(1) });
    expect(value(shallow, "q_overburden")).toBeCloseTo(235.2, 2);
    expect(value(shallow, "gamma_eff")).toBeCloseTo(57.6, 2);
    expect(Number(value(shallow, "q_ult"))).toBeLessThan(Number(value(run("struct.geo_bearing_capacity_general", SAND_BASE), "q_ult")));

    // Case 3: zw = 20 ft >= Df + B = 9 ft => no buoyancy reduction.
    const deep = run("struct.geo_bearing_capacity_general", { ...SAND_BASE, zw_ft: s(20) });
    expect(value(deep, "q_overburden")).toBe(360);
    expect(value(deep, "gamma_eff")).toBe(120);
  });

  it("Meyerhof method, eccentricity (B' = B - 2eB) and load inclination (beta) reduce q_ult as expected", () => {
    const meyerhof = run("struct.geo_bearing_capacity_general", { ...SAND_BASE, method: "meyerhof" });
    expect(value(meyerhof, "ngamma")).toBeCloseTo(15.668, 3);
    expect(Number(value(meyerhof, "q_ult"))).toBeGreaterThan(0);

    const eccentric = run("struct.geo_bearing_capacity_general", { ...SAND_BASE, e_b_ft: 0.5 });
    expect(Number(value(eccentric, "q_ult"))).toBeLessThan(Number(value(run("struct.geo_bearing_capacity_general", SAND_BASE), "q_ult")));

    const inclined = run("struct.geo_bearing_capacity_general", { ...SAND_BASE, beta_deg: 15 });
    expect(value(inclined, "ic")).toBeCloseTo((1 - 15 / 90) ** 2, 4);
    expect(value(inclined, "igamma")).toBeCloseTo((1 - 15 / 30) ** 2, 4);
    expect(Number(value(inclined, "q_ult"))).toBeLessThan(Number(value(run("struct.geo_bearing_capacity_general", SAND_BASE), "q_ult")));
  });

  it("omitted q_applied_psf returns null utilization with a 'Not checked' warning, never zero", () => {
    const { q_applied_psf: _drop, ...noDemand } = SAND_BASE;
    const r = run("struct.geo_bearing_capacity_general", noDemand);
    expect(value(r, "utilization")).toBeNull();
    expect(unit(r, "utilization")).toBeNull();
    expect(r.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked: Applied gross bearing pressure"))).toBe(true);
  });

  it("refuses invalid geometry, bare unsourced soil values, negative cohesion/FS, and submerged unit weight <= water", () => {
    expect(refused("struct.geo_bearing_capacity_general", { ...SAND_BASE, fs: s(0.5) })).toContain("fs");
    expect(refused("struct.geo_bearing_capacity_general", { ...SAND_BASE, l_ft: 4 })).toContain("l_ft");
    expect(refused("struct.geo_bearing_capacity_general", { ...SAND_BASE, b_ft: 0 })).toContain("b_ft");
    expect(refused("struct.geo_bearing_capacity_general", { ...SAND_BASE, phi_deg: 30 })).toContain("phi_deg");
    expect(refused("struct.geo_bearing_capacity_general", { ...SAND_BASE, fs: { value: 3, source: "" } })).toContain("Say where this value came from");
    expect(refused("struct.geo_bearing_capacity_general", { ...SAND_BASE, e_b_ft: 3 })).toContain("e_b_ft");
    expect(refused("struct.geo_bearing_capacity_general", { ...SAND_BASE, zw_ft: s(1), gamma_above_pcf: s(60) })).toContain("gamma_above_pcf");
    expect(refused("struct.geo_bearing_capacity_general", { ...SAND_BASE, zw_ft: s(5), gamma_below_pcf: s(62) })).toContain("gamma_below_pcf");
  });
});

describe("struct.geo_consolidation_settlement", () => {
  const TWO_LAYER_BASE = {
    b_ft: 8,
    l_ft: 12,
    df_ft: 4,
    delta_q_psf: 2500,
    stress_method: "two_to_one" as const,
    s_allow_in: 4.0,
    layers: [
      { name: "Upper OC clay", top_depth_ft: 6, thickness_ft: 8, e0: s(0.9), cc: s(0.3), cr: s(0.06), sigma_v0_psf: s(1000), pc_psf: s(1500) },
      { name: "Lower NC clay", top_depth_ft: 14, thickness_ft: 10, e0: s(0.8), cc: s(0.25), sigma_v0_psf: s(1600), ocr: s(1.0) },
    ],
  };

  it("layered OC-crossing-pc' + NC clay with 2:1 stress distribution: hand check", () => {
    const r = run("struct.geo_consolidation_settlement", TWO_LAYER_BASE);
    expect(value(r, "layer_1_z_mid")).toBe(10);
    expect(value(r, "layer_1_delta_sigma_v")).toBeCloseTo(952.38, 2);
    expect(value(r, "layer_1_regime")).toBe("OC crossing pc' (Cr + Cc)");
    expect(value(r, "layer_1_settlement")).toBeCloseTo(2.269, 3);
    expect(value(r, "layer_2_z_mid")).toBe(19);
    expect(value(r, "layer_2_delta_sigma_v")).toBeCloseTo(386.47, 2);
    expect(value(r, "layer_2_regime")).toBe("NC (sigma_v0' = pc')");
    expect(value(r, "layer_2_settlement")).toBeCloseTo(1.566, 3);
    expect([value(r, "total_settlement"), unit(r, "total_settlement")]).toEqual([3.8351, "in"]);
    expect(value(r, "utilization")).toBeCloseTo(0.9588, 4);
    expect(r.issues.some((i) => i.severity === "info" && i.message === GEO_CONSOLIDATION_SETTLEMENT_INPUTS_NOTE)).toBe(true);
    expect(r.issues.filter((i) => i.severity === "warning")).toEqual([]);
  });

  it("OC layer staying below pc' uses Cr only, and omitted s_allow_in yields null utilization + 'Not checked'", () => {
    const r = run("struct.geo_consolidation_settlement", {
      b_ft: 10,
      l_ft: 10,
      df_ft: 3,
      delta_q_psf: 1500,
      layers: [{ name: "Stiff OC clay", top_depth_ft: 5, thickness_ft: 10, e0: s(0.75), cc: s(0.28), cr: s(0.05), sigma_v0_psf: s(1200), pc_psf: s(2500) }],
    });
    expect(value(r, "layer_1_regime")).toBe("OC below pc' (Cr only)");
    expect(value(r, "total_settlement")).toBeCloseTo(0.5352, 3);
    expect(value(r, "utilization")).toBeNull();
    expect(r.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked: Allowable settlement limit"))).toBe(true);
  });

  it("Boussinesq center stress distribution and influence depth cutoff work accurately", () => {
    const r = run("struct.geo_consolidation_settlement", {
      b_ft: 6,
      l_ft: 6,
      df_ft: 2,
      delta_q_psf: 2000,
      stress_method: "boussinesq_center",
      influence_depth_ft: 12,
      layers: [
        { name: "Shallow NC clay", top_depth_ft: 5, thickness_ft: 6, e0: s(1.0), cc: s(0.3), sigma_v0_psf: s(800), ocr: s(1.0) },
        { name: "Deep clay", top_depth_ft: 16, thickness_ft: 8, e0: s(0.8), cc: s(0.25), sigma_v0_psf: s(2000), ocr: s(1.0) },
      ],
    });
    expect(value(r, "layer_1_delta_sigma_v")).toBeCloseTo(672.2, 1);
    expect(value(r, "layer_2_delta_sigma_v")).toBe(0);
    expect(value(r, "layer_2_regime")).toBe("Below influence depth (0)");
    expect(value(r, "total_settlement")).toBeCloseTo(2.8607, 3);
  });

  it("preserves touching layers in input order and refuses double counting or a partial layer without new midpoint stresses", () => {
    const id = "struct.geo_consolidation_settlement";
    const upper = TWO_LAYER_BASE.layers[0]!;
    const lower = TWO_LAYER_BASE.layers[1]!;
    const reordered = run(id, { ...TWO_LAYER_BASE, layers: [lower, upper] });
    expect(value(reordered, "total_settlement")).toBe(3.8351);
    expect(value(reordered, "layer_1_z_mid")).toBe(19);
    expect(value(run(id, { ...TWO_LAYER_BASE, influence_depth_ft: 10 }), "total_settlement")).toBe(2.269);
    expect(refused(id, { ...TWO_LAYER_BASE, influence_depth_ft: 9 })).toContain("Split layer");
    expect(refused(id, { ...TWO_LAYER_BASE, layers: [{ ...lower, top_depth_ft: 13 }, upper] })).toContain("overlaps");
    expect(refused(id, { ...TWO_LAYER_BASE, layers: [{ ...upper, pc_psf: s(800) }] })).toContain("pc_psf");
  });

  it("refuses OC layer without cr, missing stress history, conflicting pc_psf/ocr, layer above Df, and empty layers", () => {
    expect(
      refused("struct.geo_consolidation_settlement", {
        ...TWO_LAYER_BASE,
        layers: [{ name: "OC no Cr", top_depth_ft: 6, thickness_ft: 8, e0: s(0.9), cc: s(0.3), sigma_v0_psf: s(1000), pc_psf: s(1500) }],
      }),
    ).toContain("recompression index cr");
    expect(
      refused("struct.geo_consolidation_settlement", {
        ...TWO_LAYER_BASE,
        layers: [{ name: "No history", top_depth_ft: 6, thickness_ft: 8, e0: s(0.9), cc: s(0.3), sigma_v0_psf: s(1000) }],
      }),
    ).toContain("pc_psf or ocr");
    expect(
      refused("struct.geo_consolidation_settlement", {
        ...TWO_LAYER_BASE,
        layers: [{ name: "Conflict", top_depth_ft: 6, thickness_ft: 8, e0: s(0.9), cc: s(0.3), cr: s(0.06), sigma_v0_psf: s(1000), pc_psf: s(2000), ocr: s(1.2) }],
      }),
    ).toContain("conflicting");
    expect(
      refused("struct.geo_consolidation_settlement", {
        ...TWO_LAYER_BASE,
        layers: [{ name: "Above base", top_depth_ft: 2, thickness_ft: 8, e0: s(0.9), cc: s(0.3), sigma_v0_psf: s(1000), ocr: s(1.0) }],
      }),
    ).toContain("above the footing base");
    expect(refused("struct.geo_consolidation_settlement", { ...TWO_LAYER_BASE, layers: [] })).toContain("layers");
  });
});

describe("struct.geo_immediate_settlement", () => {
  const BASE = {
    b_ft: 6,
    l_ft: 12,
    delta_q_psf: 3000,
    es_ksf: s(300),
    nu: s(0.3),
    footing_rigidity: "flexible_center" as const,
    s_allow_in: 1.25,
  };

  it("flexible center, flexible corner, flexible average and rigid rectangular footing: hand checks", () => {
    const flexCenter = run("struct.geo_immediate_settlement", BASE);
    expect(value(flexCenter, "is_factor")).toBeCloseTo(1.5317, 4);
    expect([value(flexCenter, "immediate_settlement"), unit(flexCenter, "immediate_settlement")]).toEqual([1.0036, "in"]);
    expect(value(flexCenter, "utilization")).toBeCloseTo(0.8029, 4);
    expect(flexCenter.issues.some((i) => i.severity === "info" && i.message === GEO_IMMEDIATE_SETTLEMENT_INPUTS_NOTE)).toBe(true);

    const flexCorner = run("struct.geo_immediate_settlement", { ...BASE, footing_rigidity: "flexible_corner" });
    expect(value(flexCorner, "is_factor")).toBeCloseTo(1.5317 / 2, 4);
    expect(value(flexCorner, "immediate_settlement")).toBeCloseTo(1.0036 / 2, 4);

    const rigid = run("struct.geo_immediate_settlement", { ...BASE, footing_rigidity: "rigid", if_factor: s(0.85), s_allow_in: 1.0 });
    expect(value(rigid, "is_factor")).toBeCloseTo(1.2094, 4);
    expect(value(rigid, "if_factor")).toBe(0.85);
    expect(value(rigid, "immediate_settlement")).toBeCloseTo(0.6735, 4);
    expect(value(rigid, "utilization")).toBeCloseTo(0.6735, 4);
  });

  it("explicit sourced is_factor overrides formula, and omitted s_allow_in gives null + 'Not checked'", () => {
    const r = run("struct.geo_immediate_settlement", {
      b_ft: 8,
      l_ft: 8,
      delta_q_psf: 2500,
      es_ksf: s(400),
      nu: s(0.35),
      is_factor: s(0.88),
    });
    expect(value(r, "is_factor")).toBe(0.88);
    expect(value(r, "is_basis")).toBe("supplied directly with source");
    expect(value(r, "immediate_settlement")).toBeCloseTo(0.4633, 4);
    expect(value(r, "utilization")).toBeNull();
    expect(r.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked: Allowable settlement limit"))).toBe(true);
  });

  it("refuses invalid Poisson's ratio, non-positive E_s, L < B, and unsourced inputs", () => {
    expect(refused("struct.geo_immediate_settlement", { ...BASE, nu: s(0.55) })).toContain("nu");
    expect(refused("struct.geo_immediate_settlement", { ...BASE, es_ksf: s(0) })).toContain("es_ksf");
    expect(refused("struct.geo_immediate_settlement", { ...BASE, l_ft: 4 })).toContain("l_ft");
    expect(refused("struct.geo_immediate_settlement", { ...BASE, es_ksf: 300 })).toContain("es_ksf");
  });
});

describe("reference cases are pinned to each calc version and pass against the real registry", () => {
  const suites = [
    { calc: GEO_BEARING_CAPACITY_CALC, refs: GEO_BEARING_CAPACITY_REFERENCES },
    { calc: GEO_CONSOLIDATION_SETTLEMENT_CALC, refs: GEO_CONSOLIDATION_SETTLEMENT_REFERENCES },
    { calc: GEO_IMMEDIATE_SETTLEMENT_CALC, refs: GEO_IMMEDIATE_SETTLEMENT_REFERENCES },
  ] as const;

  for (const { calc, refs } of suites) {
    it(`${calc.info.id}: all ${refs.length} hand-worked reference cases match within tolerance`, () => {
      expect(calc.references).toEqual(refs);
      expect(refs.length).toBeGreaterThanOrEqual(3);
      for (const ref of refs) {
        expect(ref.version).toBe(calc.info.version);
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
  }
});

describe("live calculation sheet blocks agree with ctx.calc and refuse bad options", () => {
  const ctx = { tables: { table: () => null }, limits: {} };

  it("general bearing capacity live block evaluates q_ult, q_allow and q_net_allow matching ctx.calc", () => {
    const spec = geoBearingCapacitySheetSpec({
      options: {
        mark: "F1",
        b_ft: 6,
        l_ft: 10,
        df_ft: 3,
        c_psf: 0,
        c_psf_source: SRC,
        phi_deg: 30,
        phi_deg_source: SRC,
        gamma_above_pcf: 120,
        gamma_above_pcf_source: SRC,
        gamma_below_pcf: 120,
        gamma_below_pcf_source: SRC,
        zw_ft: 6,
        zw_ft_source: SRC,
        fs: 3,
        fs_source: SRC,
        q_applied_psf: 3500,
        method: "vesic",
      },
    });
    if ("refused" in spec) throw new Error(spec.refused);
    const ev = evaluateCalcSheet({ elements: {} }, spec, ctx);
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.q_ult).toBeCloseTo(14742.23, 1);
    expect(ev.values.q_allow).toBeCloseTo(4914.08, 1);
    expect(ev.values.q_net_allow).toBeCloseTo(4794.08, 1);
    expect(ev.values.utilization).toBeCloseTo(0.7122, 3);
    const rendered = renderCalcSheet(spec, ev).text;
    expect(rendered).toContain("GENERAL BEARING CAPACITY (VESIC) — F1");
    expect(rendered).toContain(SRC);
    expect(geoBearingCapacitySheetSpec({ options: { bogus: 1 } })).toEqual({ refused: expect.stringContaining("doesn't take bogus") });
  });

  it("consolidation settlement live block supports chunked layers_json via optionPieces and agrees with ctx.calc", () => {
    const opts = geoConsolidationSettlementSheetOptions(
      {
        b_ft: 8,
        l_ft: 12,
        df_ft: 4,
        delta_q_psf: 2500,
        stress_method: "two_to_one",
        s_allow_in: 4.0,
        layers: [
          { name: "Upper OC clay", top_depth_ft: 6, thickness_ft: 8, e0: s(0.9), cc: s(0.3), cr: s(0.06), sigma_v0_psf: s(1000), pc_psf: s(1500) },
          { name: "Lower NC clay", top_depth_ft: 14, thickness_ft: 10, e0: s(0.8), cc: s(0.25), sigma_v0_psf: s(1600), ocr: s(1.0) },
        ],
      },
      "F2",
    );
    const spec = geoConsolidationSettlementSheetSpec({ options: opts });
    if ("refused" in spec) throw new Error(spec.refused);
    const ev = evaluateCalcSheet({ elements: {} }, spec, ctx);
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.total_settlement).toBeCloseTo(3.8351, 3);
    expect(ev.values.utilization).toBeCloseTo(0.9588, 3);
    const rendered = renderCalcSheet(spec, ev).text;
    expect(rendered).toContain("Upper OC clay");
    expect(rendered).toContain("Lower NC clay");
    expect(rendered).toContain(SRC);
    expect(geoConsolidationSettlementSheetSpec({ options: { ...opts, layers_json: "[]" } })).toEqual({ refused: expect.stringContaining("not both") });
    expect(geoConsolidationSettlementSheetSpec({ options: { layers_json: "not json" } })).toEqual({ refused: expect.stringContaining("valid JSON") });
  });

  it("immediate settlement live block evaluates S_e matching ctx.calc and refuses unknown options", () => {
    const spec = geoImmediateSettlementSheetSpec({
      options: {
        mark: "F3",
        b_ft: 6,
        l_ft: 12,
        delta_q_psf: 3000,
        es_ksf: 300,
        es_ksf_source: SRC,
        nu: 0.3,
        nu_source: SRC,
        footing_rigidity: "flexible_center",
        s_allow_in: 1.25,
      },
    });
    if ("refused" in spec) throw new Error(spec.refused);
    const ev = evaluateCalcSheet({ elements: {} }, spec, ctx);
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.immediate_settlement).toBeCloseTo(1.0036, 3);
    expect(ev.values.utilization).toBeCloseTo(0.8029, 3);
    expect(geoImmediateSettlementSheetSpec({ options: { nope: 1 } })).toEqual({ refused: expect.stringContaining("doesn't take nope") });
  });
});
